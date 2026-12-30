import './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { createTestDOM, render } from './setup.js';
import { PlayerProvider, usePlayer } from '../src/context/PlayerContext.jsx';
import { LyricsContent } from '../src/components/player/LyricsContent.jsx';
import { parseLrc, activeLineIndex } from '../src/utils/lyrics.js';

test('LRC parses line times, strips word times, and derives line ends', () => {
  assert.deepEqual(parseLrc('[ti:Example]\n[0:01.2]<00:01.20>First <00:01.50>line\n[00:03.045]Second', 10), [
    { startMs: 1200, endMs: 3045, text: 'First line' },
    { startMs: 3045, endMs: 10000, text: 'Second' },
  ]);
});

test('LRC expands repeated timestamps, groups simultaneous vocals, and keeps pauses', () => {
  const lines = parseLrc('[00:01][00:05]Repeated\n[00:01]Backing\n[00:03]\n[00:60]Invalid', 8);
  assert.deepEqual(lines, [
    { startMs: 1000, endMs: 3000, text: 'Repeated\nBacking' },
    { startMs: 3000, endMs: 5000, text: '' },
    { startMs: 5000, endMs: 8000, text: 'Repeated' },
  ]);
  for (const [time, expected] of [[0, -1], [1, 0], [4, 1], [6, 2], [2, 0], [8, -1]]) {
    assert.equal(activeLineIndex(lines, time), expected);
  }
});

test('LRC supports positive and negative offset, BOM/CRLF, stable sorting and empty input', () => {
  assert.deepEqual(parseLrc('\uFEFF[offset:+1500]\r\n[00:03]Later\r\n[00:01]Early', 5), [
    { startMs: 0, endMs: 1500, text: 'Early' },
    { startMs: 1500, endMs: 5000, text: 'Later' },
  ]);
  assert.equal(parseLrc('[offset:+200]\n[00:01:50]Line')[0].startMs, 1300);
  assert.equal(parseLrc('[offset:-200]\n[00:01:50]Line')[0].startMs, 1700);
  assert.deepEqual(parseLrc(null), []);
  assert.deepEqual(parseLrc('[ar:Artist]\nUntimed text'), []);
  assert.equal(activeLineIndex([], 1), -1);
});

test('BUG-11: compact LyricsContent renders active interlude line with three dots and keeps auto-scroll working', async () => {
  createTestDOM();
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => 'application/json' },
    text: async () => JSON.stringify({}),
    json: async () => ({}),
  });

  const lyricsResult = {
    loading: false,
    retry: () => {},
    data: {
      synced: true,
      source: 'lrclib',
      offsetMs: 0,
      lines: [
        { startMs: 1000, endMs: 4000, text: 'Opening line' },
        { startMs: 4000, endMs: 12000, text: '', isInterlude: true },
        { startMs: 12000, endMs: 18000, text: 'After interlude' },
      ],
    },
  };

  let player;
  function Probe() {
    player = usePlayer();
    return null;
  }

  const view = await render(
    <PlayerProvider userId="bug11-user">
      <Probe />
      <LyricsContent compact={true} result={lyricsResult} />
    </PlayerProvider>
  );

  try {
    await React.act(async () => {
      player.playTrack({ id: 77, title: 'Interlude Song', artist: 'Artist', duration: 20, available: true });
    });

    const scrollEl = view.container.find((el) => el.className?.includes('lyrics-scroll'));
    assert.ok(scrollEl, 'Expected .lyrics-scroll container');
    const scrollCalls = [];
    scrollEl.scrollTo = (opts) => scrollCalls.push(opts);

    // Move playback time into the interlude (6s, between 4s and 12s)
    const audio = player.audioRef.current;
    await React.act(async () => {
      audio.readyState = 4;
      audio.duration = 20;
      audio.currentTime = 6;
      audio.dispatchEvent({ type: 'timeupdate' });
    });

    const activeInterlude = view.container.find(
      (el) => el.className?.includes('lyrics-line') && el.className?.includes('is-interlude') && el.className?.includes('is-active')
    );
    assert.ok(activeInterlude, 'Compact mode must render .lyrics-line.is-interlude.is-active during an interlude');
    const dots = activeInterlude.findAll((el) => el.className?.split(/\s+/).includes('lyrics-dot'));
    assert.equal(dots.length, 3, 'Interlude line must render three .lyrics-dot elements');
    assert.ok(scrollCalls.length >= 1, 'Auto-scroll must fire when interlude becomes active');

    // Advance into the following lyric line (13s) -> active line switches cleanly
    const callsBeforeNext = scrollCalls.length;
    await React.act(async () => {
      audio.currentTime = 13;
      audio.dispatchEvent({ type: 'timeupdate' });
    });

    const interludeStillActive = view.container.find(
      (el) => el.className?.includes('is-interlude') && el.className?.includes('is-active')
    );
    assert.equal(interludeStillActive, null, 'Interlude must no longer be active after moving to next line');
    const activeLyric = view.container.find(
      (el) => el.className?.includes('lyrics-line') && el.className?.includes('is-active') && !el.className?.includes('is-interlude')
    );
    assert.ok(activeLyric);
    assert.match(activeLyric.textContent, /After interlude/);
    assert.ok(scrollCalls.length > callsBeforeNext, 'Auto-scroll must fire again when moving to next line');
  } finally {
    await view.unmount();
  }
});

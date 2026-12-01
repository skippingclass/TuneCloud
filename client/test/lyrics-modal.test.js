import './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { DOMNode, createTestDOM, render, click, changeInput, submitForm, flushAsync } from './setup.js';
import { PlayerProvider, usePlayer } from '../src/context/PlayerContext.jsx';
import { FavoritesProvider } from '../src/context/FavoritesContext.jsx';
import { ThemeProvider } from '../src/context/ThemeContext.jsx';
import { NowPlaying } from '../src/components/player/NowPlaying.jsx';
import { LyricsModal } from '../src/components/player/LyricsModal.jsx';
import { LyricsSourcesSettings } from '../src/components/common/LyricsSourcesSettings.jsx';
import { setAuthToken } from '../src/api.js';

DOMNode.prototype.scrollTo = function () { this.scrollCalls = (this.scrollCalls || 0) + 1; };

async function harness() {
  createTestDOM();
  setAuthToken('test-user');
  let player;
  function Probe() { player = usePlayer(); return null; }
  const view = await render(<FavoritesProvider><PlayerProvider><Probe /><LyricsModal /><NowPlaying /></PlayerProvider></FavoritesProvider>);
  return { ...view, player: () => player };
}
const track = id => ({ id, title: `Test ${id}`, artist: 'Artist', duration: 10 });
const response = (lyrics, source = 'lrc.red', synced = true) => ({ ok: true, status: 200, json: async () => ({ lyrics, source, synced }) });

test('lyrics modal highlights whole lines, credits lrc.red, seeks and scrolls only on line changes', async () => {
  globalThis.fetch = async url => url.startsWith('/api/lyrics')
    ? response('[00:01]<00:01>First <00:01.50>line\n[00:03]Second line') : response('');
  const view = await harness();
  try {
    await React.act(async () => { view.player().playTrack(track(6101)); view.player().setIsLyricsOpen(true); });
    await flushAsync();
    const credit = view.container.find(el => el.tagName === 'A' && el.textContent === 'Lyrics via lrc.red');
    assert.equal(credit.getAttribute('href'), 'https://lrc.red');
    assert.equal(view.container.textContent.includes('<00:'), false);
    const line = text => view.container.find(el => el.getAttribute('role') === 'button' && el.textContent === text);
    const audio = view.player().audioRef.current;
    await React.act(async () => { audio.currentTime = 1.5; audio.dispatchEvent({ type: 'timeupdate' }); });
    assert.equal(line('First line').getAttribute('aria-current'), 'true');
    const scroll = view.container.find(el => el.className === 'lyrics-scroll');
    const scrolls = scroll.scrollCalls;
    await React.act(async () => { audio.currentTime = 2; audio.dispatchEvent({ type: 'timeupdate' }); });
    assert.ok(scrolls > 0);
    assert.equal(scroll.scrollCalls, scrolls);
    await click(line('Second line'));
    assert.equal(audio.currentTime, 3);
    assert.equal(line('Second line').getAttribute('aria-current'), 'true');
    await React.act(async () => view.player().seek(1));
    assert.equal(line('First line').getAttribute('aria-current'), 'true');
  } finally { await view.unmount(); }
});

test('lyrics modal aborts stale loads on track change/close, including a switch to a cached track', async () => {
  const pending = new Map();
  globalThis.fetch = (url, options = {}) => {
    if (!url.startsWith('/api/lyrics')) return Promise.resolve(response(''));
    const id = new URL(url, 'http://localhost').searchParams.get('id');
    if (id === '6201') return Promise.resolve(response('[00:01]Cached line'));
    return new Promise(resolve => pending.set(id, { resolve, signal: options.signal }));
  };
  const view = await harness();
  try {
    await React.act(async () => { view.player().playTrack(track(6201)); view.player().setIsLyricsOpen(true); });
    await flushAsync();
    await React.act(async () => view.player().playTrack(track(6202)));
    assert.equal(pending.get('6202').signal.aborted, false);
    await React.act(async () => view.player().playTrack(track(6201)));
    assert.equal(pending.get('6202').signal.aborted, true);
    await React.act(async () => pending.get('6202').resolve(response('[00:01]Stale line')));
    assert.ok(view.container.textContent.includes('Cached line'));
    assert.equal(view.container.textContent.includes('Stale line'), false);
    await React.act(async () => view.player().playTrack(track(6203)));
    await React.act(async () => view.player().setIsLyricsOpen(false));
    assert.equal(pending.get('6203').signal.aborted, true);
    await React.act(async () => pending.get('6203').resolve(response('[00:01]Closed line')));
  } finally { await view.unmount(); }
});

test('lyrics modal retries failed lookups on reopening and preserves plain text display', async () => {
  let attempts = 0;
  globalThis.fetch = async url => {
    if (!url.startsWith('/api/lyrics')) return response('');
    if (++attempts === 1) return { ok: false, status: 503, json: async () => ({ error: 'Temporary failure' }) };
    return response('Plain first line\nPlain second line', 'local', false);
  };
  const view = await harness();
  try {
    await React.act(async () => { view.player().playTrack(track(6301)); view.player().setIsLyricsOpen(true); });
    await flushAsync();
    await React.act(async () => view.player().setIsLyricsOpen(false));
    await React.act(async () => view.player().setIsLyricsOpen(true));
    await flushAsync();
    assert.equal(attempts, 2);
    assert.ok(view.container.textContent.includes('Plain first line\nPlain second line'));
    assert.equal(view.container.find(el => el.getAttribute('aria-current') === 'true'), null);
  } finally { await view.unmount(); }
});

test('empty successful lyric responses show the compact empty state and retry performs a new request', async () => {
  let requests = 0;
  globalThis.fetch = async url => url.startsWith('/api/lyrics')
    ? (++requests === 1 ? response('   ', 'local', false) : response('Recovered lyrics', 'local', false)) : response('');
  const view = await harness();
  try {
    await React.act(async () => { view.player().playTrack(track(6401)); view.player().setIsNowPlayingOpen(true); });
    await flushAsync();
    const content = () => view.container.find(el => el.className?.split(' ').includes('lyrics-content'));
    assert.ok(content().className.includes('is-compact'));
    assert.ok(content().className.includes('is-empty'));
    const retry = view.container.find(el => el.tagName === 'BUTTON' && el.textContent === 'Try again');
    assert.ok(retry);
    await click(retry);
    await flushAsync();
    assert.equal(requests, 2);
    assert.equal(content().className.includes('is-empty'), false);
    assert.ok(content().textContent.includes('Recovered lyrics'));
  } finally { await view.unmount(); }
});

test('lyrics modal renders conditional Spicy Lyrics attribution for community vs commercial sources', async () => {
  globalThis.fetch = async url => {
    if (!url.startsWith('/api/lyrics')) return response('');
    const id = new URL(url, 'http://localhost').searchParams.get('id');
    if (id === '6501') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          synced: true,
          type: 'syllable',
          source: 'spicy_lyrics',
          lyrics: '[00:01.00]Wake up, F1LTHY',
          attribution: {
            provider: 'spicy_lyrics',
            songWriters: ['Jordan Carter'],
            uploader: { id: '1', username: 'onoff', url: 'https://spicylyrics.org/uid/1' },
            maker: { id: '2', username: 'Olaf', url: 'https://spicylyrics.org/uid/2' },
          },
          richLines: [{
            startMs: 1000,
            endMs: 2500,
            text: 'Wake up, F1LTHY',
            opposite: true,
            syllables: [{ text: 'Wake', startMs: 1000, endMs: 1500 }, { text: 'up,', startMs: 1500, endMs: 2000 }, { text: 'F1LTHY', startMs: 2000, endMs: 2500 }],
          }],
        }),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        synced: true,
        type: 'line',
        source: 'spicy_lyrics',
        lyrics: '[00:01.00]Commercial line',
        attribution: { provider: 'apple_music' },
      }),
    };
  };

  const view = await harness();
  try {
    await React.act(async () => { view.player().playTrack(track(6501)); view.player().setIsLyricsOpen(true); });
    await flushAsync();
    // Attribution appears only in the footer at the end of lyrics, not in the top-left header corner.
    const topCorner = view.container.find(el => el.className === 'full-player-source');
    assert.equal(topCorner.textContent, '');
    assert.ok(view.container.find(el => el.tagName === 'A' && el.textContent === 'Spicy Lyrics'));
    const makerLink = view.container.find(el => el.tagName === 'A' && el.textContent === 'Olaf');
    const uploaderLink = view.container.find(el => el.tagName === 'A' && el.textContent === 'onoff');
    assert.equal(makerLink.getAttribute('href'), 'https://spicylyrics.org/uid/2');
    assert.equal(uploaderLink.getAttribute('href'), 'https://spicylyrics.org/uid/1');
    assert.ok(view.container.textContent.includes('Written by Jordan Carter'));
    const oppLine = view.container.find(el => el.className?.includes('is-opposite'));
    assert.ok(oppLine);

    await React.act(async () => { view.player().playTrack(track(6502)); });
    await flushAsync();
    assert.ok(view.container.textContent.includes('Lyrics via Apple Music'));
    assert.equal(view.container.textContent.includes('Uploaded by'), false);
    assert.equal(view.container.textContent.includes('Synced by'), false);
  } finally { await view.unmount(); }
});

test('lyrics modal renders animated waiting dots on instrumental pauses >= 3s', async () => {
  globalThis.fetch = async url => url.startsWith('/api/lyrics')
    ? response('[00:05.00]First line after intro\n[00:09.00]Second line', 'lrclib', true)
    : response('');
  const view = await harness();
  try {
    await React.act(async () => { view.player().playTrack(track(6550)); view.player().setIsLyricsOpen(true); });
    await flushAsync();
    const audio = view.player().audioRef.current;
    await React.act(async () => { audio.currentTime = 2.0; audio.dispatchEvent({ type: 'timeupdate' }); });
    const interlude = view.container.find(el => el.className?.includes('is-interlude') && el.className?.includes('is-active'));
    assert.ok(interlude);
    const dots = interlude.findAll(el => el.className === 'lyrics-dot');
    assert.equal(dots.length, 3);
  } finally { await view.unmount(); }
});

test('lyrics modal animates background vocals with syllable spans when word bloom is enabled', async () => {
  createTestDOM();
  localStorage.setItem('tunecloud-lyrics-glow', 'true');
  setAuthToken('test-user');
  let player;
  function Probe() { player = usePlayer(); return null; }
  globalThis.fetch = async url => {
    if (!url.startsWith('/api/lyrics')) return response('');
    return {
      ok: true,
      status: 200,
      json: async () => ({
        synced: true,
        type: 'syllable',
        source: 'spicy_lyrics',
        lyrics: '[00:01.00]Main vocal',
        attribution: { provider: 'spicy_lyrics', uploader: { id: '1', username: 'u1', url: 'https://spicylyrics.org/uid/1' } },
        richLines: [{
          startMs: 1000,
          endMs: 3000,
          text: 'Main vocal',
          syllables: [{ text: 'Main', startMs: 1000, endMs: 1500 }, { text: 'vocal', startMs: 1500, endMs: 2200 }],
          background: [{
            startMs: 2000,
            endMs: 3000,
            text: '(Yeah yeah)',
            syllables: [{ text: '(Yeah', startMs: 2000, endMs: 2500 }, { text: 'yeah)', startMs: 2500, endMs: 3000 }],
          }],
        }],
      }),
    };
  };

  const view = await render(
    <ThemeProvider>
      <FavoritesProvider>
        <PlayerProvider><Probe /><LyricsModal /></PlayerProvider>
      </FavoritesProvider>
    </ThemeProvider>
  );
  try {
    await React.act(async () => { player.playTrack(track(6601)); player.setIsLyricsOpen(true); });
    await flushAsync();
    const audio = player.audioRef.current;
    await React.act(async () => { audio.currentTime = 2.3; audio.dispatchEvent({ type: 'timeupdate' }); });
    const bgLine = view.container.find(el => el.className?.includes('lyrics-bg-line'));
    assert.ok(bgLine);
    assert.ok(bgLine.className.includes('has-bloom'));
    const bgWords = view.container.findAll(el => el.className === 'lyrics-bg-word');
    assert.equal(bgWords.length, 2);
    assert.equal(bgWords[0].textContent, '(Yeah');
    assert.equal(bgWords[1].textContent, 'yeah)');
  } finally {
    localStorage.removeItem('tunecloud-lyrics-glow');
    await view.unmount();
  }
});

test('LyricsSourcesSettings loads sources, reorders priority, disables embedded, and clears cache for admins', async () => {
  createTestDOM();
  setAuthToken('test-user');
  let savedPayload = null;
  let clearedCalls = 0;
  let currentSources = [
    { id: 'local', enabled: true, configured: true },
    { id: 'embedded', enabled: true, configured: true },
    { id: 'spicy_lyrics', enabled: true, configured: true },
    { id: 'lrc.red', enabled: true, configured: false },
    { id: 'lrclib', enabled: true, configured: true },
  ];
  globalThis.fetch = async (url, opts = {}) => {
    if (url === '/api/lyrics/settings' && (!opts.method || opts.method === 'GET')) {
      return { ok: true, status: 200, json: async () => ({ sources: currentSources, isDefault: true }) };
    }
    if (url === '/api/lyrics/settings' && opts.method === 'PUT') {
      savedPayload = JSON.parse(opts.body);
      currentSources = savedPayload.sources.map(s => ({ ...s, configured: s.id !== 'lrc.red' }));
      return { ok: true, status: 200, json: async () => ({ sources: currentSources, isDefault: false }) };
    }
    if (url === '/api/lyrics/cache' && opts.method === 'DELETE') {
      clearedCalls++;
      return { ok: true, status: 200, json: async () => ({ cleared: 12 }) };
    }
    return response('');
  };

  const view = await render(<LyricsSourcesSettings user={{ id: 1, is_admin: true }} />);
  try {
    await flushAsync();
    assert.ok(view.container.textContent.includes('Embedded tags'));
    assert.ok(view.container.textContent.includes('Not configured'));

    // Move Spicy Lyrics API up
    const moveUpBtn = view.container.find(el => el.tagName === 'BUTTON' && el.getAttribute('aria-label') === 'Move Spicy Lyrics API up');
    assert.ok(moveUpBtn);
    await click(moveUpBtn);
    await flushAsync();
    assert.deepEqual(savedPayload.sources.map(s => s.id), ['local', 'spicy_lyrics', 'embedded', 'lrc.red', 'lrclib']);

    // Disable Embedded tags
    const embeddedToggleLabel = view.container.find(el => el.tagName === 'LABEL' && el.getAttribute('aria-label') === 'Enable Embedded tags');
    const embeddedCheckbox = embeddedToggleLabel.find(el => el.tagName === 'INPUT');
    await changeInput(embeddedCheckbox, '');
    await flushAsync();
    assert.equal(savedPayload.sources.find(s => s.id === 'embedded').enabled, false);

    // Clear cache button (admin)
    const clearBtn = view.container.find(el => el.tagName === 'BUTTON' && el.textContent.includes('Clear cached lyrics'));
    assert.ok(clearBtn);
    await click(clearBtn);
    await flushAsync();
    assert.equal(clearedCalls, 1);
    assert.ok(view.container.textContent.includes('Cleared 12 cached tracks'));
  } finally {
    await view.unmount();
  }
});

test('LyricsModal tools popover adjusts offset live, picks a match, and imports lyrics', async () => {
  let offsetSaved = null;
  let selectedPayload = null;
  let importedPayload = null;

  globalThis.fetch = async (url, opts = {}) => {
    if (url.startsWith('/api/lyrics/candidates')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            { id: '123', providerId: 'netease', sourceName: 'NetEase', title: 'Test 6901', artist: 'Artist', durationSec: 180, syncType: 'word' },
          ],
        }),
      };
    }
    if (url === '/api/lyrics/select' && opts.method === 'POST') {
      selectedPayload = JSON.parse(opts.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          synced: true,
          type: 'syllable',
          lyrics: '[00:01.00]Picked NetEase line',
          source: 'netease',
          offsetMs: 0,
          manualOverride: true,
        }),
      };
    }
    if (url === '/api/lyrics/import' && opts.method === 'POST') {
      importedPayload = JSON.parse(opts.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          synced: true,
          type: 'line',
          lyrics: '[00:02.00]Imported custom line',
          source: 'imported',
          offsetMs: 0,
          manualOverride: true,
        }),
      };
    }
    if (url === '/api/lyrics/offset' && opts.method === 'PUT') {
      offsetSaved = JSON.parse(opts.body);
      return { ok: true, status: 200, json: async () => ({ offsetMs: offsetSaved.offsetMs }) };
    }
    if (url.startsWith('/api/lyrics')) {
      return response('[00:01.00]Initial line', 'lrclib', true);
    }
    return response('');
  };

  const view = await harness();
  try {
    await React.act(async () => {
      view.player().playTrack(track(6901));
      view.player().setIsLyricsOpen(true);
    });
    await flushAsync();
    assert.ok(view.container.textContent.includes('Initial line'));

    // Open Lyrics options popover
    const trigger = view.container.find(el => el.tagName === 'BUTTON' && el.getAttribute('aria-label') === 'Lyrics options');
    assert.ok(trigger);
    await click(trigger);
    await flushAsync();

    // Switch to Match tab -> auto-searches -> click candidate
    const matchTab = view.container.find(el => el.tagName === 'BUTTON' && el.textContent === 'Match');
    await click(matchTab);
    await flushAsync();
    const candRow = view.container.find(el => el.tagName === 'BUTTON' && el.textContent.includes('NetEase'));
    assert.ok(candRow);
    await click(candRow);
    await flushAsync();
    assert.equal(selectedPayload.providerId, 'netease');
    assert.equal(selectedPayload.candidateId, '123');
    assert.ok(view.container.textContent.includes('Picked NetEase line'));

    // Reopen -> Import tab -> paste LRC -> Save
    await click(trigger);
    await flushAsync();
    const importTab = view.container.find(el => el.tagName === 'BUTTON' && el.textContent === 'Import');
    await click(importTab);
    await flushAsync();
    const textarea = view.container.find(el => el.tagName === 'TEXTAREA');
    await changeInput(textarea, '[00:02.00]Imported custom line');
    const importForm = view.container.find(el => el.tagName === 'FORM');
    await submitForm(importForm);
    await flushAsync();
    assert.equal(importedPayload.trackId, 6901);
    assert.ok(view.container.textContent.includes('Imported custom line'));
  } finally {
    await view.unmount();
  }
});

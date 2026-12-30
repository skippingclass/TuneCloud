import './setup.js';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { createTestDOM, render, flushAsync } from './setup.js';
import { PlayerProvider, usePlayer } from '../src/context/PlayerContext.jsx';
import { readPlaybackSession } from '../src/utils/playback.js';
import { api, setAuthToken } from '../src/api.js';

beforeEach(() => {
  createTestDOM();
  setAuthToken('test-token');
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => 'application/json' },
    text: async () => JSON.stringify({}),
    json: async () => ({}),
  });
});

const tracks = [1, 2, 3].map((id) => ({
  id,
  title: `Track ${id}`,
  artist: 'Artist',
  duration: 120,
  available: true,
}));

async function mountPlayer(userId = 'prev-user') {
  let player;
  function Probe() {
    player = usePlayer();
    return null;
  }
  const view = await render(
    <PlayerProvider userId={userId}>
      <Probe />
    </PlayerProvider>
  );
  return { ...view, player: () => player };
}

test('BUG-04: prev() after the last track ends switches to previous track and persisted position is 0', async () => {
  const view = await mountPlayer('bug04-user');
  try {
    await React.act(async () => view.player().playTrack(tracks[2], tracks));
    assert.equal(view.player().currentTrack.id, 3);

    const audio = view.player().audioRef.current;
    await React.act(async () => {
      audio.readyState = 4;
      audio.duration = 120;
      audio.currentTime = 120;
      audio.paused = true;
      audio.ended = true;
      audio.dispatchEvent({ type: 'ended' });
    });

    assert.equal(view.player().currentTime, 0);
    assert.equal(view.player().isPlaying, false);
    assert.equal(audio.currentTime, 0);

    const persisted = readPlaybackSession('tunecloud-playback:bug04-user');
    assert.ok(persisted);
    assert.equal(persisted.currentTime, 0, 'Persisted position after queue end must be 0, not duration');

    // Simulate non-seekable live stream where currentTime remained at duration while ended === true.
    audio.currentTime = 120;
    audio.ended = true;
    await React.act(async () => view.player().prev());

    assert.equal(view.player().currentTrack.id, 2, 'prev() from ended last track must move to previous track');
    assert.equal(view.player().currentTime, 0);

    // Ensure actively playing track (ended = false) past 3s still restarts via prev() normally.
    const activeAudio = view.player().audioRef.current;
    await React.act(async () => {
      activeAudio.ended = false;
      activeAudio.paused = false;
      activeAudio.readyState = 4;
      activeAudio.duration = 120;
      activeAudio.currentTime = 15;
      activeAudio.dispatchEvent({ type: 'timeupdate' });
    });
    await React.act(async () => view.player().prev());
    assert.equal(view.player().currentTrack.id, 2);
    assert.equal(view.player().currentTime, 0);
  } finally {
    await view.unmount();
  }
});

test('BUG-05: prev() restart (>3s) resets listening state, sends now-playing again, and scrobbles with a new eventId', async () => {
  const origScrobble = api.scrobble;
  const origLastfm = api.lastfm;
  const origLastfmNowPlaying = api.lastfmNowPlaying;
  const origLastfmScrobble = api.lastfmScrobble;
  const origPerfNow = performance.now.bind(performance);

  const scrobbleCalls = [];
  const nowPlayingCalls = [];
  const lastfmScrobbleCalls = [];
  let fakeNow = 10_000;

  performance.now = () => fakeNow;
  api.scrobble = async (id, eventId) => {
    scrobbleCalls.push({ id, eventId });
    return { ok: true };
  };
  api.lastfm = async () => ({
    configured: true,
    connected: true,
    connectionId: 'conn-1',
    needsReauth: false,
    settings: {
      enabled: true,
      now_playing: true,
      min_duration: 30,
      percent: 50,
      seconds: 30,
    },
  });
  api.lastfmNowPlaying = async (payload) => {
    nowPlayingCalls.push(payload);
    return { ok: true };
  };
  api.lastfmScrobble = async (payload) => {
    lastfmScrobbleCalls.push(payload);
    return { accepted: true };
  };

  const view = await mountPlayer('bug05-user');
  try {
    await flushAsync(20);
    await React.act(async () => view.player().playTrack(tracks[1], tracks));
    const audio = view.player().audioRef.current;

    const advanceListening = async (fromSec, toSec) => {
      await React.act(async () => {
        audio.readyState = 4;
        audio.duration = 60;
        audio.paused = false;
        audio.ended = false;
        audio.currentTime = fromSec;
        audio.dispatchEvent({ type: 'timeupdate' });
      });
      fakeNow += (toSec - fromSec) * 1000;
      await React.act(async () => {
        audio.currentTime = toSec;
        audio.dispatchEvent({ type: 'timeupdate' });
      });
      await flushAsync(10);
    };

    // First play: listen 35s (> 30s threshold) -> triggers scrobble #1 & now-playing #1
    await advanceListening(0, 35);
    assert.equal(scrobbleCalls.length, 1);
    assert.equal(nowPlayingCalls.length, 1);
    assert.equal(lastfmScrobbleCalls.length, 1);
    const firstEventId = scrobbleCalls[0].eventId;
    assert.ok(firstEventId);
    assert.equal(nowPlayingCalls[0].eventId, firstEventId);

    // Press Previous while past 3s -> restarts current track at 0 and resets listening state
    await React.act(async () => view.player().prev());
    assert.equal(view.player().currentTrack.id, 2);
    assert.equal(view.player().currentTime, 0);

    // Second play of the restarted track: listen 35s -> must scrobble again with a new eventId and re-send now-playing
    fakeNow += 1000;
    await advanceListening(0, 35);
    assert.equal(scrobbleCalls.length, 2, 'Restarted track via prev() must produce a second scrobble');
    assert.equal(nowPlayingCalls.length, 2, 'Restarted track via prev() must re-send Last.fm now-playing');
    assert.equal(lastfmScrobbleCalls.length, 2, 'Restarted track via prev() must queue a second Last.fm scrobble');

    const secondEventId = scrobbleCalls[1].eventId;
    assert.ok(secondEventId);
    assert.notEqual(secondEventId, firstEventId, 'Restarted play must generate a distinct eventId');
    assert.equal(nowPlayingCalls[1].eventId, secondEventId);
  } finally {
    await view.unmount();
    performance.now = origPerfNow;
    api.scrobble = origScrobble;
    api.lastfm = origLastfm;
    api.lastfmNowPlaying = origLastfmNowPlaying;
    api.lastfmScrobble = origLastfmScrobble;
  }
});

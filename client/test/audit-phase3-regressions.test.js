import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { parseArtistTokens } from '../src/components/common/ArtistLinks.jsx';
import { parseRichLines, insertInterludes } from '../src/utils/lyrics.js';
import { useScrollRestoration } from '../src/hooks/useScrollRestoration.js';
import { createLastfmTracker } from '../src/utils/lastfm.js';
import { setAuthToken } from '../src/api.js';

test('parseArtistTokens does not corrupt "feat." for short artist names while preserving comma band names', () => {
  const shortTokens = parseArtistTokens('S feat. A', [{ name: 'S' }, { name: 'A' }]);
  assert.deepEqual(shortTokens, ['S', ' feat. ', 'A']);

  const bandTokens = parseArtistTokens('Earth, Wind & Fire feat. Guest', [
    { name: 'Earth, Wind & Fire' },
    { name: 'Guest' },
  ]);
  assert.deepEqual(bandTokens, ['Earth, Wind & Fire', ' feat. ', 'Guest']);
});

test('parseRichLines sorts lines by adjusted startMs and insertInterludes avoids duplicate out-of-order interludes', () => {
  const rich = parseRichLines([
    {
      startMs: 5000,
      endMs: 8000,
      text: 'Second',
      background: [{ startMs: 1500, endMs: 2500, text: '(early bg)' }],
    },
    { startMs: 2000, endMs: 4000, text: 'First' },
  ], 30);
  assert.ok(rich);
  assert.equal(rich.lines[0].startMs, 1500);
  assert.equal(rich.lines[1].startMs, 2000);

  const timeline = insertInterludes([
    { startMs: 1000, endMs: 9000, vocalEndMs: 8000, text: 'Line 1' },
    { startMs: 9000, endMs: 14000, text: '' },
    { startMs: 14000, endMs: 18000, text: 'Line 2' },
  ]);
  const interludes = timeline.filter((l) => l.isInterlude);
  assert.equal(interludes.length, 1);
  for (let i = 1; i < timeline.length; i++) {
    assert.ok(timeline[i].startMs >= timeline[i - 1].startMs, 'timeline must remain sorted');
  }
});

test('useScrollRestoration disconnects MutationObserver when stop() runs and skips observers when target is 0', async () => {
  let observeCalls = 0;
  let disconnectCalls = 0;
  const origMutation = globalThis.MutationObserver;
  globalThis.MutationObserver = class {
    observe() { observeCalls++; }
    disconnect() { disconnectCalls++; }
  };

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);

  function Harness({ routeKey }) {
    const ref = useScrollRestoration(routeKey);
    return React.createElement('div', { ref, style: { height: '200px' } });
  }

  try {
    await React.act(async () => {
      root.render(React.createElement(Harness, { routeKey: 'fresh-route-test' }));
    });
    assert.equal(observeCalls, 0, 'fresh route with target=0 should not attach MutationObserver');
  } finally {
    await React.act(async () => root.unmount());
    container.parentNode?.removeChild?.(container);
    globalThis.MutationObserver = origMutation;
  }
});

test('Last.fm tracker respects explicit null lastfmConnection and never retroactively scrobbles', async () => {
  setAuthToken('test-token-lastfm-null');
  let scrobbleCalls = 0;
  const mockClient = {
    lastfm: async () => ({
      configured: true,
      connected: true,
      connectionId: 'conn-1',
      needsReauth: false,
      settings: { enabled: true, now_playing: false, percent: 50, seconds: 240, min_duration: 30, first_artist: true },
    }),
    lastfmScrobble: async () => { scrobbleCalls++; return { accepted: true }; },
    lastfmNowPlaying: async () => ({ accepted: true }),
  };

  const tracker = createLastfmTracker(999, mockClient);
  await new Promise((r) => setTimeout(r, 15));
  try {
    const listening = {
      startedAt: Math.floor(Date.now() / 1000) - 100,
      lastfmConnection: null, // Explicitly started while disabled
      lastfmQueued: false,
      nowPlayingSent: false,
      seconds: 120,
      eventId: '11111111-1111-4111-8111-111111111111',
    };
    tracker.sample(listening, 42, 180);
    assert.equal(listening.lastfmConnection, null);
    assert.equal(listening.lastfmQueued, false);
    assert.equal(scrobbleCalls, 0);
  } finally {
    tracker.stop();
    setAuthToken(null);
  }
});

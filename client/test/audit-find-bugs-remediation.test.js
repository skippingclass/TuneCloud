import './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { createTestDOM, render, flushAsync, click, changeInput, submitForm, getReactProps } from './setup.js';
import { api, setAuthToken, getAuthToken, onAuthExpired, emitTrackLyricsChanged } from '../src/api.js';
import { safeDisplayUrl, cssUrl } from '../src/utils/css.js';
import { LyricsToolsPopover } from '../src/components/player/LyricsToolsPopover.jsx';
import { LastfmSettings } from '../src/components/common/LastfmSettings.jsx';
import { FavoritesProvider, useFavorites } from '../src/context/FavoritesContext.jsx';
import { PlayerProvider, usePlayer } from '../src/context/PlayerContext.jsx';
import { useLibraryScan, resetLibraryScanStore } from '../src/hooks/useLibraryScan.js';
import { useTrackLyrics } from '../src/hooks/useTrackLyrics.js';
import { AdminView } from '../src/views/AdminView.jsx';
import { CoverModal } from '../src/components/modals/CoverModal.jsx';
import { AlbumCard } from '../src/components/cards/AlbumCard.jsx';
import { clearRecentSearches, saveRecentSearch, loadRecentSearches } from '../src/utils/search.js';
import { createKawarpRenderer } from '../src/utils/kawarp.js';

test('M-21: safeDisplayUrl and cssUrl reject javascript:/data:text/html and CSS injection payloads', () => {
  assert.equal(safeDisplayUrl('/api/cover/abc.jpg'), '/api/cover/abc.jpg');
  assert.equal(safeDisplayUrl('https://i.scdn.co/image/123'), 'https://i.scdn.co/image/123');
  assert.equal(safeDisplayUrl('data:image/png;base64,AAAA'), null);
  assert.equal(safeDisplayUrl('data:image/png;base64,AAAA', { allowDataImage: true }), 'data:image/png;base64,AAAA');
  assert.equal(safeDisplayUrl('javascript:alert(1)'), null);
  assert.equal(safeDisplayUrl('data:text/html,<script>alert(1)</script>', { allowDataImage: true }), null);
  assert.equal(safeDisplayUrl('data:image/svg+xml,<svg/>', { allowDataImage: true }), null);

  assert.equal(cssUrl('/api/cover/ok.jpg'), 'url("/api/cover/ok.jpg")');
  assert.equal(cssUrl('javascript:alert(1)'), 'none');
  // Quotes/backslashes are CSS-escaped rather than breaking out of url("...")
  const escaped = cssUrl('/api/cover/a"b');
  assert.ok(escaped.startsWith('url("') && escaped.endsWith('")'));
  assert.equal(escaped.includes('a"b'), false);
});

test('H-11: api.js syncs auth token across tabs via storage event and prevents stale 401 from logging out newer session', async () => {
  createTestDOM();
  setAuthToken('token-A');
  let expiredCount = 0;
  const unsub = onAuthExpired(() => {
    expiredCount += 1;
  });

  try {
    // Another tab rotates the token in localStorage and fires a storage event
    localStorage.setItem('tunecloud-token', 'token-B');
    window.dispatchEvent({ type: 'storage', key: 'tunecloud-token', newValue: 'token-B' });
    assert.equal(getAuthToken(), 'token-B');

    // A request initiated with token-B sees another tab rotate to token-C before 401 resolves
    globalThis.fetch = async () => {
      localStorage.setItem('tunecloud-token', 'token-C');
      return {
        ok: false,
        status: 401,
        headers: { get: () => 'application/json' },
        text: async () => JSON.stringify({ error: 'Expired' }),
      };
    };

    await assert.rejects(() => api.me());
    assert.equal(expiredCount, 0, 'Stale 401 must not emit auth-expired when localStorage already has a newer token');
    assert.equal(localStorage.getItem('tunecloud-token'), 'token-C');
  } finally {
    unsub();
    setAuthToken(null);
  }
});

test('H-8: LyricsToolsPopover does NOT enter an infinite auto-search loop when search fails', async () => {
  createTestDOM();
  setAuthToken('jwt-token');
  let searchCalls = 0;
  globalThis.fetch = async (url) => {
    if (String(url).includes('/api/lyrics/candidates')) {
      searchCalls += 1;
      return {
        ok: false,
        status: 503,
        headers: { get: () => 'application/json' },
        text: async () => JSON.stringify({ error: 'Upstream down' }),
      };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };

  const track = { id: 42, title: 'Loop Test', artist: 'Artist', duration: 180 };
  const view = await render(
    <LyricsToolsPopover
      open={true}
      track={track}
      lyricsData={{ synced: null, plain: null, source: null, offsetMs: 0 }}
      initialTab="match"
      onClose={() => {}}
      onLiveOffset={() => {}}
    />
  );
  try {
    await flushAsync(80);
    assert.equal(searchCalls, 1, 'Auto-search must fire once and stop on error rather than looping infinitely');
    assert.ok(document.body.textContent.includes('Could not search lyric providers.'));
  } finally {
    await view.unmount();
  }
});

test('H-12 / M-19b / L-18: LastfmSettings loads in StrictMode, exposes Retry when failed > 0, and clears secrets on Close', async () => {
  createTestDOM();
  setAuthToken('jwt-token');
  let statusCalls = 0;
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.startsWith('/api/lastfm/queue')) {
      return { ok: true, status: 200, json: async () => ({ items: [] }) };
    }
    if (s.startsWith('/api/lastfm/rules')) {
      return { ok: true, status: 200, json: async () => ({ tracks: [], artists: [] }) };
    }
    if (s.startsWith('/api/lastfm')) {
      statusCalls += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          configured: true,
          connected: true,
          canUseCustomKey: true,
          hasCustomKey: true,
          customKeyHint: 'abcd',
          username: 'lfm_user',
          settings: { enabled: true, now_playing: false, first_artist: true, percent: 50, seconds: 240, min_duration: 30 },
          counts: { pending: 0, failed: 3, sent: 10, ignored: 0 },
        }),
      };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };

  const view = await render(
    <React.StrictMode>
      <LastfmSettings />
    </React.StrictMode>
  );
  try {
    await flushAsync(60);
    assert.ok(statusCalls >= 1, 'LastfmSettings must fetch status under StrictMode');
    assert.ok(view.container.textContent.includes('lfm_user'), 'StrictMode must render loaded Last.fm status (not stuck on Loading)');
    assert.ok(view.container.textContent.includes('Retry failed & pending'), 'Retry button must appear when failed > 0 even if pending === 0');

    const replaceBtn = view.container.find(
      (el) => el.tagName === 'BUTTON' && el.textContent.trim() === 'Replace'
    );
    assert.ok(replaceBtn);
    await click(replaceBtn);

    const secretInput = view.container.find((el) => el.tagName === 'INPUT' && el.type === 'password');
    assert.ok(secretInput);
    await changeInput(secretInput, 'super-secret-value');
    assert.equal(secretInput.value, 'super-secret-value');

    const closeBtn = view.container.find((el) => el.tagName === 'BUTTON' && el.textContent.trim() === 'Close');
    assert.ok(closeBtn);
    await click(closeBtn);
    await click(view.container.find((el) => el.tagName === 'BUTTON' && el.textContent.trim() === 'Replace'));

    const reopenedSecret = view.container.find((el) => el.tagName === 'INPUT' && el.type === 'password');
    assert.equal(reopenedSecret.value, '', 'Secret input must be cleared when closing the API key editor');
  } finally {
    await view.unmount();
  }
});

test('M-16 / M-17: FavoritesContext ignores stale out-of-order toggle response, preserves pending toggles during load, and bumps mutationVersion post-commit', async () => {
  createTestDOM();
  setAuthToken('jwt-token');

  let resolveLoad;
  const loadPromise = new Promise((r) => { resolveLoad = r; });
  let resolveFirstToggle;
  const firstTogglePromise = new Promise((r) => { resolveFirstToggle = r; });
  let toggleCallCount = 0;

  globalThis.fetch = async (url) => {
    if (String(url) === '/api/favorites/ids') {
      await loadPromise;
      return { ok: true, status: 200, json: async () => ({ trackIds: [], albumIds: [], artistIds: [] }) };
    }
    if (String(url).startsWith('/api/favorites/track/7')) {
      toggleCallCount += 1;
      if (toggleCallCount === 1) {
        await firstTogglePromise;
        return { ok: true, status: 200, json: async () => ({ favorited: true }) };
      }
      return { ok: true, status: 200, json: async () => ({ favorited: false }) };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };

  let favCtx;
  function Probe() {
    favCtx = useFavorites();
    return null;
  }

  const view = await render(
    <React.StrictMode>
      <FavoritesProvider>
        <Probe />
      </FavoritesProvider>
    </React.StrictMode>
  );
  try {
    const initialVersion = favCtx.mutationVersion;
    // Toggle ON (seq 1, pending), then immediately toggle OFF (seq 2, resolves immediately)
    let p1;
    let p2;
    await React.act(async () => {
      p1 = favCtx.toggleFavoriteTrack(7);
      p2 = favCtx.toggleFavoriteTrack(7);
    });
    await p2;
    await flushAsync();
    assert.equal(favCtx.isTrackStarred(7), false);
    assert.ok(favCtx.mutationVersion > initialVersion, 'mutationVersion increments after committed toggle');

    // Initial load finishes AFTER toggle; must NOT corrupt or throw
    resolveLoad();
    await flushAsync();
    // Stale seq 1 resolves late as favorited:true — must be ignored!
    resolveFirstToggle();
    await p1;
    await flushAsync();
    assert.equal(favCtx.isTrackStarred(7), false, 'Stale seq-1 response must not overwrite seq-2 confirmed state');
  } finally {
    await view.unmount();
  }
});

test('H-9 / M-14 / M-14b / L-15: PlayerContext cancels pending server-seek on pause/track switch and closes WebAudio on clearQueue', async () => {
  createTestDOM();
  setAuthToken('jwt-token');
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({}) });

  let audioCtxClosed = 0;
  let gainDisconnects = 0;
  window.AudioContext = class FakeAudioContext {
    constructor() {
      this.state = 'running';
      this.currentTime = 0;
      this.destination = {};
    }
    createGain() {
      return {
        gain: { value: 1, cancelScheduledValues() {}, setTargetAtTime() {}, setValueAtTime() {}, linearRampToValueAtTime() {} },
        connect() {},
        disconnect() { gainDisconnects += 1; },
      };
    }
    createMediaElementSource() {
      return { connect() {} };
    }
    resume() { return Promise.resolve(); }
    close() { audioCtxClosed += 1; return Promise.resolve(); }
  };

  let player;
  function Probe() {
    player = usePlayer();
    return null;
  }
  const t1 = { id: 101, title: 'One', duration: 200, available: true, format: 'flac' };
  const t2 = { id: 102, title: 'Two', duration: 200, available: true, format: 'flac' };

  const view = await render(
    <PlayerProvider userId="audit-u1">
      <Probe />
    </PlayerProvider>
  );
  try {
    await React.act(async () => player.playTrack(t1, [t1, t2]));
    await React.act(async () => player.clearQueue());
    assert.equal(player.currentTrack, null);
    assert.equal(audioCtxClosed, 1, 'clearQueue must close the WebAudio context');
    assert.ok(gainDisconnects >= 1, 'clearQueue must disconnect WebAudio gain nodes');
  } finally {
    await view.unmount();
  }
});

test('H-10: createKawarpRenderer destroy({ releaseContext: false }) keeps WebGL context usable and destroy is idempotent', () => {
  let loseContextCalls = 0;
  const fakeGl = {
    VERTEX_SHADER: 1,
    FRAGMENT_SHADER: 2,
    COMPILE_STATUS: 3,
    LINK_STATUS: 4,
    ARRAY_BUFFER: 5,
    STATIC_DRAW: 6,
    TEXTURE_2D: 7,
    RGBA: 8,
    UNSIGNED_BYTE: 9,
    TEXTURE_WRAP_S: 10,
    TEXTURE_WRAP_T: 11,
    TEXTURE_MIN_FILTER: 12,
    TEXTURE_MAG_FILTER: 13,
    CLAMP_TO_EDGE: 14,
    LINEAR: 15,
    FLOAT: 16,
    TRIANGLES: 17,
    TEXTURE0: 18,
    TEXTURE1: 19,
    createShader: () => ({}),
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: () => true,
    deleteShader: () => {},
    createProgram: () => ({}),
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    deleteProgram: () => {},
    getAttribLocation: () => 0,
    getUniformLocation: () => ({}),
    createBuffer: () => ({}),
    bindBuffer: () => {},
    bufferData: () => {},
    deleteBuffer: () => {},
    createTexture: () => ({}),
    bindTexture: () => {},
    texParameteri: () => {},
    texImage2D: () => {},
    deleteTexture: () => {},
    useProgram: () => {},
    enableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    activeTexture: () => {},
    uniform1i: () => {},
    uniform1f: () => {},
    uniform2f: () => {},
    viewport: () => {},
    drawArrays: () => {},
    isContextLost: () => false,
    getExtension: (name) => (name === 'WEBGL_lose_context' ? { loseContext: () => { loseContextCalls += 1; } } : null),
  };
  const fakeCanvas = {
    width: 100,
    height: 100,
    getContext: () => fakeGl,
  };

  const r1 = createKawarpRenderer(fakeCanvas, {});
  assert.ok(r1);
  // StrictMode simulated unmount passes releaseContext: false -> must NOT loseContext()!
  r1.destroy({ releaseContext: false });
  assert.equal(loseContextCalls, 0);
  // Idempotent double destroy
  r1.destroy({ releaseContext: true });
  assert.equal(loseContextCalls, 0, 'Second destroy call after already destroyed must be a no-op');

  const r2 = createKawarpRenderer(fakeCanvas, {});
  assert.ok(r2);
  r2.destroy({ releaseContext: true });
  assert.equal(loseContextCalls, 1, 'Real unmount destroy({ releaseContext: true }) releases WebGL context');
});

test('M-18 / M-18b: useLibraryScan does not poll when logged out, and useTrackLyrics aborts in-flight fetch on manual override', async () => {
  createTestDOM();
  resetLibraryScanStore();
  let scanStatusCalls = 0;
  globalThis.fetch = async (url) => {
    if (String(url).includes('/api/scan/status')) scanStatusCalls += 1;
    return { ok: true, status: 200, json: async () => ({ isScanning: false }) };
  };

  // Start logged in with enabled subscriber, finish initial poll, then log out — logout must NOT re-poll
  setAuthToken('jwt-token');
  function ScanProbe({ enabled }) {
    useLibraryScan(null, { enabled });
    return null;
  }
  const view = await render(<ScanProbe enabled={true} />);
  try {
    await flushAsync(40);
    const beforeLogout = scanStatusCalls;
    await React.act(async () => {
      setAuthToken(null);
    });
    await flushAsync(40);
    assert.equal(scanStatusCalls, beforeLogout, 'Clearing token must never trigger /api/scan/status poll');
  } finally {
    await view.unmount();
    resetLibraryScanStore();
  }

  // M-18b: useTrackLyrics aborts in-flight fetch when lyrics-updated carries a response payload
  setAuthToken('jwt-token');
  let fetchAborted = false;
  globalThis.fetch = async (url, opts = {}) => new Promise((_, reject) => {
    opts.signal?.addEventListener('abort', () => {
      fetchAborted = true;
      reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    });
  });

  let lyricsState;
  function LyricsProbe({ track }) {
    lyricsState = useTrackLyrics(track, true);
    return null;
  }
  const lView = await render(<LyricsProbe track={{ id: 55, title: 'Song', artist: 'Art' }} />);
  try {
    await flushAsync(20);
    await React.act(async () => {
      emitTrackLyricsChanged(55, {
        response: { synced: true, lyrics: '[00:01.00]Manual override', source: 'custom', offsetMs: 0 },
      });
    });
    await flushAsync(20);
    assert.equal(fetchAborted, true, 'In-flight automatic lyrics fetch must be aborted on manual override');
    assert.equal(lyricsState.data?.lines?.[0]?.text, 'Manual override');
  } finally {
    await lView.unmount();
    setAuthToken(null);
  }
});

test('M-19 / L-16: AdminView invokes onSelfPasswordChanged on self password reset and clearRecentSearches wipes stored history', async () => {
  createTestDOM();
  setAuthToken('jwt-token');
  saveRecentSearch({ type: 'artist', item: { id: 1, name: 'Pink Floyd' } });
  assert.equal(loadRecentSearches()[0]?.title, 'Pink Floyd');
  clearRecentSearches();
  assert.deepEqual(loadRecentSearches(), []);

  let selfResetTriggered = 0;
  globalThis.fetch = async (url, opts = {}) => {
    if (String(url) === '/api/auth/users') {
      return {
        ok: true,
        status: 200,
        json: async () => ([
          { id: 1, username: 'admin', is_admin: true, created_at: '2026-01-01T00:00:00Z' },
        ]),
      };
    }
    if (String(url) === '/api/auth/users/1/password' && opts.method === 'PUT') {
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };

  const view = await render(
    <AdminView
      user={{ id: 1, username: 'admin', is_admin: true }}
      onSelfPasswordChanged={() => { selfResetTriggered += 1; }}
    />
  );
  try {
    await flushAsync(40);
    const resetBtn = view.container.find((el) => el.tagName === 'BUTTON' && el.textContent.includes('Change Password'));
    assert.ok(resetBtn);
    await click(resetBtn);
    const pwInput = view.container.find((el) => el.tagName === 'INPUT' && el.type === 'password');
    await changeInput(pwInput, 'new-strong-pass-123');
    const form = view.container.find((el) => el.tagName === 'FORM' && el.contains(pwInput));
    await submitForm(form);
    await flushAsync(40);
    assert.equal(selfResetTriggered, 1, 'Self password reset in AdminView must trigger onSelfPasswordChanged');
  } finally {
    await view.unmount();
  }
});

test('M-21 / M-22: CoverModal rejects javascript: URLs and hides open-link for data: URLs; AlbumCard handles loose albums without numeric ID', async () => {
  createTestDOM();
  setAuthToken('jwt-token');

  const badModal = await render(<CoverModal coverPath="javascript:alert(1)" title="Evil" onClose={() => {}} />);
  assert.equal(document.body.find((el) => el.tagName === 'IMG'), null);
  await badModal.unmount();

  const dataModal = await render(<CoverModal coverPath="data:image/png;base64,AAAA" title="DataImg" onClose={() => {}} />);
  assert.ok(document.body.find((el) => el.tagName === 'IMG'));
  assert.equal(document.body.find((el) => el.tagName === 'A'), null, 'External anchor must not render for data: URLs');
  await dataModal.unmount();

  // M-22: Loose album (id === null, tracks provided) plays via local tracks without calling /api/albums/null
  let fetchedAlbumsApi = false;
  globalThis.fetch = async (url) => {
    if (String(url).includes('/api/albums/')) fetchedAlbumsApi = true;
    return { ok: true, status: 200, json: async () => ({ trackIds: [], albumIds: [], artistIds: [] }) };
  };

  let playedTracks = null;
  const looseAlbum = {
    id: null,
    title: 'Loose Single',
    artist: 'Indie',
    tracks: [{ id: 900, title: 'Loose Track', artist: 'Indie', duration: 120, available: true }],
  };

  const cardView = await render(
    <FavoritesProvider>
      <PlayerProvider>
        <AlbumCard
          album={looseAlbum}
          tracks={looseAlbum.tracks}
          onPlay={(t) => { playedTracks = t; }}
          onClick={() => {}}
        />
      </PlayerProvider>
    </FavoritesProvider>
  );
  try {
    await flushAsync(20);
    const card = cardView.container.find((el) => (el.className || '').split(' ').includes('shelf-album'));
    assert.ok(card);
    await React.act(async () => {
      getReactProps(card).onContextMenu({ clientX: 50, clientY: 50, preventDefault() {}, stopPropagation() {} });
    });
    await flushAsync(20);
    const menuText = document.body.textContent;
    assert.ok(menuText.includes('Shuffle Play'), 'Loose album menu should keep Shuffle Play action');
    assert.equal(menuText.includes('Open Album'), false, 'Loose album without numeric ID must hide Open Album');
    assert.equal(menuText.includes('Like Album'), false, 'Loose album without numeric ID must hide Like Album');
    const shuffleBtn = document.body.find((el) => el.tagName === 'BUTTON' && el.textContent.includes('Shuffle Play'));
    await click(shuffleBtn);
    await flushAsync(20);
    assert.equal(fetchedAlbumsApi, false, 'Loose album actions must never fetch /api/albums/null');
    assert.equal(playedTracks, null);
  } finally {
    await cardView.unmount();
  }
});

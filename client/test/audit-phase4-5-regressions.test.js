import './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { createTestDOM, render, click, flushAsync } from './setup.js';
import { api, ApiError, setAuthToken } from '../src/api.js';
import { parseLocation } from '../src/App.jsx';
import { AlbumsView } from '../src/views/AlbumsView.jsx';
import { AdminView } from '../src/views/AdminView.jsx';
import { AddToPlaylistModal } from '../src/components/modals/AddToPlaylistModal.jsx';
import { Sidebar } from '../src/components/layout/Sidebar.jsx';
import { PlayerProvider } from '../src/context/PlayerContext.jsx';
import { FavoritesProvider } from '../src/context/FavoritesContext.jsx';
import { useLibraryScan, resetLibraryScanStore } from '../src/hooks/useLibraryScan.js';
import { detectBrowserAudioFormat } from '../src/utils/audioQuality.js';
import { createPwaController } from '../src/pwa.js';

test('parseLocation safely decodes malformed percent-encoding and falls back on invalid IDs', () => {
  assert.doesNotThrow(() => parseLocation('/album/%ZZ', ''));
  assert.deepEqual(parseLocation('/album/%ZZ', ''), { view: 'albums', param: null });
  assert.deepEqual(parseLocation('/album/not-a-number', ''), { view: 'albums', param: null });
  assert.deepEqual(parseLocation('/playlist/abc', ''), { view: 'playlists', param: null });
  assert.deepEqual(parseLocation('/playlist/123abc', ''), { view: 'playlists', param: null });
  assert.deepEqual(parseLocation('/artist/42', ''), { view: 'artist', param: { id: 42 } });
  assert.deepEqual(parseLocation('/browse/%E0%A4%A', ''), { view: 'browse', param: '%E0%A4%A' });
});

test('api fetchJson throws ApiError on HTML 200 fallback, accepts 204, and strips empty query params', async () => {
  createTestDOM();
  setAuthToken('jwt-token');
  const requestedUrls = [];

  globalThis.fetch = async (url) => {
    requestedUrls.push(url);
    if (url.startsWith('/api/albums')) {
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'text/html' },
        text: async () => '<!doctype html><html></html>',
      };
    }
    if (url.startsWith('/api/lyrics/cache')) {
      return { ok: true, status: 204, headers: { get: () => '0' } };
    }
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      text: async () => JSON.stringify({ tracks: [], total: 0 }),
    };
  };

  await assert.rejects(() => api.albums(), (err) => err instanceof ApiError && err.status === 200);
  assert.deepEqual(await api.clearLyricsCache(), {});
  await api.history({ limit: 50, offset: 0, q: undefined, empty: '' });
  assert.equal(requestedUrls.at(-1), '/api/history?limit=50&offset=0');
});

test('AlbumsView sends order=desc for duration/play_count, exposes pre-1986 years, and clamps stale page', async () => {
  createTestDOM();
  setAuthToken('jwt-token');
  sessionStorage.setItem('tunecloud-view:AlbumsView.jsx:page', '5');
  sessionStorage.setItem('tunecloud-view:AlbumsView.jsx:sortBy', JSON.stringify('duration'));

  const albumRequests = [];
  globalThis.fetch = async (url) => {
    if (url.startsWith('/api/albums')) {
      const parsed = new URL(url, 'http://localhost');
      albumRequests.push({
        sort: parsed.searchParams.get('sort'),
        order: parsed.searchParams.get('order'),
        offset: Number(parsed.searchParams.get('offset') || 0),
      });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          albums: parsed.searchParams.get('offset') === '0'
            ? [{ id: 1, title: 'Abbey Road', artist: 'The Beatles', year: 1969 }]
            : [],
          total: 1,
        }),
      };
    }
    return { ok: true, status: 200, json: async () => [] };
  };

  const view = await render(
    <FavoritesProvider>
      <PlayerProvider>
        <AlbumsView />
      </PlayerProvider>
    </FavoritesProvider>,
  );
  try {
    await flushAsync(40);
    assert.ok(albumRequests.length >= 2, 'Should clamp stale page 5 back to page 1');
    assert.equal(albumRequests[0].sort, 'duration');
    assert.equal(albumRequests[0].order, 'desc');
    assert.equal(albumRequests.at(-1).offset, 0);
    assert.ok(view.container.textContent.includes('Abbey Road'));

    const yearSelect = view.container.find(
      (el) => el.getAttribute('role') === 'combobox' && el.getAttribute('aria-label') === 'Filter by year',
    );
    await click(yearSelect);
    const options = document.body.findAll((el) => el.getAttribute('role') === 'option');
    assert.ok(options.some((opt) => opt.textContent === '1969'), 'Expected 1969 to be selectable in year filter');
  } finally {
    await view.unmount();
  }
});

test('AddToPlaylistModal formats single-element array track title cleanly', async () => {
  createTestDOM();
  setAuthToken('jwt-token');
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ playlists: [] }),
  });

  const view = await render(
    <AddToPlaylistModal
      track={[{ id: 9, title: 'Time', artist: 'Pink Floyd' }]}
      onClose={() => {}}
    />,
  );
  try {
    await flushAsync();
    assert.ok(view.container.textContent.includes('Time — Pink Floyd'));
    assert.equal(view.container.textContent.includes('undefined'), false);
  } finally {
    await view.unmount();
  }
});

test('Sidebar hides Rescan library for non-admins and AdminView blocks non-admin API fetches', async () => {
  createTestDOM();
  setAuthToken('jwt-token');
  const urls = [];
  globalThis.fetch = async (url) => {
    urls.push(url);
    return { ok: true, status: 200, json: async () => ({ isScanning: false }) };
  };

  const nonAdminSidebar = await render(
    <Sidebar
      activeView="home"
      onViewChange={() => {}}
      user={{ id: 2, username: 'guest', is_admin: false }}
      onLogout={() => {}}
      open={true}
    />,
  );
  await flushAsync();
  assert.equal(nonAdminSidebar.container.textContent.includes('Rescan library'), false);
  assert.equal(urls.some((u) => u.includes('/scan/status')), false);
  await nonAdminSidebar.unmount();

  const nonAdminView = await render(
    <AdminView user={{ id: 2, username: 'guest', is_admin: false }} />,
  );
  await flushAsync();
  assert.ok(nonAdminView.container.textContent.includes('Access denied'));
  assert.equal(urls.some((u) => u.includes('/auth/users')), false);
  await nonAdminView.unmount();
});

test('useLibraryScan shares a single poller across subscribers and resets cleanly on failure', async () => {
  createTestDOM();
  resetLibraryScanStore();
  setAuthToken('admin-jwt');

  let statusCalls = 0;
  globalThis.fetch = async (url, opts = {}) => {
    if (url === '/api/scan/status') {
      statusCalls += 1;
      return { ok: true, status: 200, json: async () => ({ isScanning: false }) };
    }
    if (url === '/api/scan' && opts.method === 'POST') {
      return { ok: false, status: 500, statusText: 'Error', json: async () => ({ error: 'Busy' }) };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };

  let scanA, scanB;
  function SubA() {
    scanA = useLibraryScan(undefined, { enabled: true });
    return null;
  }
  function SubB() {
    scanB = useLibraryScan(undefined, { enabled: true });
    return null;
  }

  const view = await render(
    <>
      <SubA />
      <SubB />
    </>,
  );
  try {
    await flushAsync();
    assert.equal(statusCalls, 1, 'Multiple subscribers should share one status poll');
    await React.act(async () => {
      await scanA.startScan();
    });
    await flushAsync();
    assert.equal(scanA.scanning, false);
    assert.equal(scanB.scanning, false);
  } finally {
    await view.unmount();
    resetLibraryScanStore();
  }
});

test('detectBrowserAudioFormat isolates cache per allowed-format set and PWA retries failed registration', async () => {
  createTestDOM();
  const origCreate = document.createElement.bind(document);
  document.createElement = (tag) => {
    if (tag === 'audio') {
      return {
        canPlayType: (mime) => (mime.includes('opus') || mime.includes('aac') ? 'probably' : ''),
      };
    }
    return origCreate(tag);
  };

  try {
    assert.equal(detectBrowserAudioFormat(['aac', 'mp3']), 'aac');
    assert.equal(detectBrowserAudioFormat(['opus', 'aac', 'mp3']), 'opus');
  } finally {
    document.createElement = origCreate;
  }

  // PWA retry registration on checkUpdate when initial register failed
  let attempts = 0;
  let updated = 0;
  const listeners = new Map();
  const emitter = (extra = {}) => ({
    ...extra,
    addEventListener(name, fn) {
      if (!listeners.has(name)) listeners.set(name, []);
      listeners.get(name).push(fn);
    },
  });
  const win = emitter({ isSecureContext: true, matchMedia: () => emitter({ matches: false }) });
  const nav = {
    serviceWorker: emitter({
      register: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('Offline');
        return emitter({
          waiting: null,
          active: {},
          installing: null,
          update: async () => { updated += 1; },
        });
      },
    }),
  };

  const pwa = createPwaController(win, nav);
  pwa.start({ registerWorker: true });
  await flushAsync();
  assert.equal(attempts, 1);
  assert.ok(pwa.getSnapshot().error.length > 0);

  await pwa.checkUpdate();
  assert.equal(attempts, 2);
  assert.equal(updated, 1);
  assert.equal(pwa.getSnapshot().error, '');
});

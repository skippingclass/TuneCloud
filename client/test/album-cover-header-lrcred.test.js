import './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { createTestDOM, render, click, flushAsync } from './setup.js';
import { ThemeProvider, APPEARANCE_DEFAULTS, useTheme } from '../src/context/ThemeContext.jsx';
import { FavoritesProvider } from '../src/context/FavoritesContext.jsx';
import { PlayerProvider, usePlayer } from '../src/context/PlayerContext.jsx';
import { AlbumDetailView } from '../src/views/AlbumDetailView.jsx';
import { SettingsView } from '../src/views/SettingsView.jsx';
import { Header } from '../src/components/layout/Header.jsx';
import { LyricsContent } from '../src/components/player/LyricsContent.jsx';
import App from '../src/App.jsx';
import { setAuthToken } from '../src/api.js';

const json = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

test('AlbumDetailView uses album_cover_path instead of track 1 custom cover_path and reports exact album title', async () => {
  createTestDOM();
  setAuthToken('test-token');
  globalThis.fetch = async (url) => {
    if (String(url).startsWith('/api/albums/267')) {
      return json([
        {
          id: 7795,
          title: 'shootin',
          album: 'HIM',
          album_id: 267,
          artist: 'Nettspend',
          album_artist: 'Nettspend',
          album_artist_id: 42,
          track_number: 1,
          duration: 145,
          cover_path: '/api/cover/track_7795.jpeg?v=track1',
          album_cover_path: '/api/cover/album_267.jpeg?v=consensus',
        },
        {
          id: 7799,
          title: 'beep beep',
          album: 'HIM',
          album_id: 267,
          artist: 'Nettspend',
          album_artist: 'Nettspend',
          album_artist_id: 42,
          track_number: 2,
          duration: 132,
          cover_path: '/api/cover/album_267.jpeg?v=consensus',
          album_cover_path: '/api/cover/album_267.jpeg?v=consensus',
        },
      ]);
    }
    if (String(url).startsWith('/api/cover/album/267/motion')) return json({ available: false });
    if (String(url).startsWith('/api/albums?')) return json({ albums: [], total: 0 });
    return json({});
  };

  let resolvedTitle = null;
  const view = await render(
    <ThemeProvider>
      <FavoritesProvider>
        <PlayerProvider>
          <AlbumDetailView
            album={{ id: 267, title: 'HIM', cover_path: '/api/cover/track_7795.jpeg?v=track1' }}
            onTitleResolved={(t) => { resolvedTitle = t; }}
          />
        </PlayerProvider>
      </FavoritesProvider>
    </ThemeProvider>
  );

  try {
    await flushAsync();
    const imgs = view.container.findAll((el) => el.tagName === 'IMG' && el.getAttribute('alt') === 'HIM');
    assert.ok(imgs.length > 0, 'Expected album hero cover image');
    assert.ok(
      imgs[0].getAttribute('src').includes('/api/cover/album_267.jpeg?v=consensus'),
      `Expected consensus album cover, got ${imgs[0].getAttribute('src')}`
    );
    assert.equal(imgs[0].getAttribute('src').includes('track_7795'), false);
    assert.equal(resolvedTitle, 'HIM');
  } finally {
    await view.unmount();
  }
});

test('lrc.red word-by-word toggle defaults to off, only affects lrc.red, and toggles cleanly in SettingsView', async () => {
  createTestDOM();
  setAuthToken('test-token');
  assert.equal(APPEARANCE_DEFAULTS.lrcRedWordSync, false);

  globalThis.fetch = async (url) => {
    if (String(url).includes('/api/lyrics/settings')) {
      return json({ sources: [{ id: 'lrc.red', enabled: true, configured: true }], isDefault: true });
    }
    if (String(url).includes('/api/lastfm/queue')) return json({ items: [] });
    if (String(url).includes('/api/lastfm/rules')) return json({ artists: [], tracks: [] });
    if (String(url).includes('/api/lastfm')) {
      return json({
        configured: false,
        connected: false,
        connection: null,
        settings: {
          enabled: false,
          nowPlayingEnabled: false,
          minDurationSec: 30,
          minPlayPercent: 50,
          minPlaySec: 240,
          retryLimit: 10,
        },
        counts: { pending: 0, sent: 0, failed: 0 },
      });
    }
    return json({});
  };

  let themeApi;
  let playerApi;
  function Probe() {
    themeApi = useTheme();
    playerApi = usePlayer();
    return null;
  }

  const lrcRedResult = {
    loading: false,
    retry: () => {},
    data: {
      synced: true,
      hasWordSync: true,
      source: 'lrc.red',
      lines: [
        {
          startMs: 1000,
          endMs: 5000,
          text: 'Hello world',
          wordTokens: [
            { text: 'Hello', isWord: true, startMs: 1000, endMs: 2000 },
            { text: ' ', isWord: false, startMs: 2000, endMs: 2100 },
            { text: 'world', isWord: true, startMs: 2100, endMs: 3000 },
          ],
        },
      ],
      wordLines: null,
      offsetMs: 0,
    },
  };

  const spicyResult = {
    ...lrcRedResult,
    data: { ...lrcRedResult.data, source: 'spicy_lyrics' },
  };

  const view = await render(
    <ThemeProvider>
      <FavoritesProvider>
        <PlayerProvider>
          <Probe />
          <SettingsView user={{ id: 1, is_admin: false }} />
          <div data-testid="lrcred">
            <LyricsContent enabled result={lrcRedResult} />
          </div>
          <div data-testid="spicy">
            <LyricsContent enabled result={spicyResult} />
          </div>
        </PlayerProvider>
      </FavoritesProvider>
    </ThemeProvider>
  );

  try {
    await flushAsync();
    await React.act(async () => {
      playerApi.playTrack({ id: 9001, title: 'Song', artist: 'Artist', duration: 60 });
    });
    const audio = playerApi.audioRef.current;
    await React.act(async () => {
      audio.currentTime = 2;
      audio.dispatchEvent({ type: 'timeupdate' });
    });

    const lrcRedWrap = view.container.find((el) => el.getAttribute('data-testid') === 'lrcred');
    const spicyWrap = view.container.find((el) => el.getAttribute('data-testid') === 'spicy');

    // Default: lrc.red word-by-word OFF, Spicy Lyrics word-by-word ON
    assert.equal(lrcRedWrap.findAll((el) => el.className?.includes('lyrics-word')).length, 0);
    assert.equal(lrcRedWrap.find((el) => el.className?.includes('has-word-bloom')), null);
    assert.ok(spicyWrap.findAll((el) => el.className?.includes('lyrics-word')).length > 0);
    assert.ok(spicyWrap.find((el) => el.className?.includes('has-word-bloom')));

    // Toggle "Word-by-word for lrc.red" ON in SettingsView
    const lrcRedLabel = view.container.find(
      (el) => el.tagName === 'LABEL' && el.textContent.includes('Word-by-word for lrc.red')
    );
    assert.ok(lrcRedLabel, 'Expected Word-by-word for lrc.red option in SettingsView');
    const lrcRedCheckbox = lrcRedLabel.find((el) => el.tagName === 'INPUT');
    assert.equal(lrcRedCheckbox.checked, false);

    await React.act(async () => {
      themeApi.setLrcRedWordSync(true);
    });
    assert.equal(localStorage.getItem('tunecloud-lrcred-word-sync'), 'true');
    assert.ok(lrcRedWrap.findAll((el) => el.className?.includes('lyrics-word')).length > 0);
    assert.ok(lrcRedWrap.find((el) => el.className?.includes('has-word-bloom')));

    // Disabling global Word-by-word bloom hides the lrc.red sub-toggle and disables both
    await React.act(async () => {
      themeApi.setLyricsGlow(false);
    });
    assert.equal(
      view.container.find((el) => el.tagName === 'LABEL' && el.textContent.includes('Word-by-word for lrc.red')),
      null
    );
    assert.equal(lrcRedWrap.findAll((el) => el.className?.includes('lyrics-word')).length, 0);
    assert.equal(spicyWrap.findAll((el) => el.className?.includes('lyrics-word')).length, 0);
  } finally {
    await view.unmount();
  }
});

test('Header preserves exact album title casing without capitalize and App restores title after reload/popstate', async () => {
  createTestDOM();
  const headerView = await render(
    <Header currentView="album" currentViewTitle="early life crisis" />
  );
  try {
    const heading = headerView.container.find((el) => el.tagName === 'H2');
    assert.equal(heading.textContent, 'early life crisis');
    assert.equal(heading.className.split(/\s+/).includes('capitalize'), false);
  } finally {
    await headerView.unmount();
  }

  // Simulate direct load / reopened tab on /album/88 where route param has no title
  createTestDOM();
  setAuthToken('valid-jwt');
  window.location.pathname = '/album/88';
  window.location.search = '';
  window.history = {
    state: { idx: 0 },
    pushState(state, _title, url) { this.state = state; window.location.pathname = url; },
    replaceState(state, _title, url) { this.state = state; window.location.pathname = url; },
    back() {},
    forward() {},
  };

  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.startsWith('/api/auth/me')) {
      return json({ authenticated: true, user: { id: 1, username: 'u', is_admin: false } });
    }
    if (u.startsWith('/api/albums/88')) {
      return json([
        {
          id: 501,
          title: 'track one',
          album: 'early life crisis',
          album_id: 88,
          artist: 'Nettspend',
          album_artist: 'Nettspend',
          album_artist_id: 42,
          track_number: 1,
          duration: 120,
          cover_path: '/api/cover/album_88.jpeg',
          album_cover_path: '/api/cover/album_88.jpeg',
        },
      ]);
    }
    if (u.startsWith('/api/favorites')) return json({ tracks: [], albums: [], artists: [] });
    if (u.startsWith('/api/albums?')) return json({ albums: [], total: 0 });
    if (u.startsWith('/api/cover/album/88/motion')) return json({ available: false });
    return json({});
  };

  const appView = await render(<App />);
  try {
    await flushAsync();
    await flushAsync();
    const header = appView.container.find((el) => el.tagName === 'HEADER');
    const h2 = header.find((el) => el.tagName === 'H2');
    assert.equal(h2.textContent, 'early life crisis');

    // Simulate closing/going back to /albums and returning via popstate (with or without state title)
    window.location.pathname = '/albums';
    await React.act(async () => {
      window.dispatchEvent({ type: 'popstate', state: { view: 'albums', param: null, idx: 0 } });
    });
    assert.equal(header.find((el) => el.tagName === 'H2').textContent, 'Albums');

    window.location.pathname = '/album/88';
    await React.act(async () => {
      window.dispatchEvent({
        type: 'popstate',
        state: { view: 'album', param: { id: 88, title: 'early life crisis' }, idx: 1 },
      });
    });
    assert.equal(header.find((el) => el.tagName === 'H2').textContent, 'early life crisis');

    // Even if popstate has no title in state, AlbumDetailView resolves it back to 'early life crisis'
    await React.act(async () => {
      window.dispatchEvent({ type: 'popstate', state: { idx: 1 } });
    });
    await flushAsync();
    assert.equal(header.find((el) => el.tagName === 'H2').textContent, 'early life crisis');
  } finally {
    await appView.unmount();
  }
});

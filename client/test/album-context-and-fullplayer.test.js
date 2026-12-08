import './setup.js';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { createTestDOM, render, click, flushAsync, getReactProps } from './setup.js';
import { PlayerProvider, usePlayer } from '../src/context/PlayerContext.jsx';
import { FavoritesProvider, useFavorites } from '../src/context/FavoritesContext.jsx';
import { AlbumCard } from '../src/components/cards/AlbumCard.jsx';
import { AlbumActionsProvider } from '../src/components/cards/AlbumContextMenu.jsx';
import { LyricsModal } from '../src/components/player/LyricsModal.jsx';
import { HomeView } from '../src/views/HomeView.jsx';
import { DOMNode } from './setup.js';
import { setAuthToken } from '../src/api.js';

const named = (root, label) => root.find((el) => el.getAttribute('aria-label') === label);
const byClass = (root, name) => root.find((el) => el.className?.split(' ').includes(name));

beforeEach(() => {
  createTestDOM();
  setAuthToken('test-album-menu');
});

test('AlbumCard right-click opens context menu with play next, queue, playlist, favorite, navigation, and cover preview', async () => {
  const album1 = {
    id: 41,
    title: 'Midnight Tape',
    artist: 'Luna',
    artist_id: 9,
    year: 2025,
    cover_path: 'cover-41.jpg',
    duration: 360,
  };
  const album2 = {
    id: 42,
    title: 'Second Tape',
    artist: 'Nova',
    artist_id: 10,
    year: 2024,
    cover_path: 'cover-42.jpg',
    duration: 240,
  };
  const albumTracks = [
    { id: 4101, title: 'Intro', artist: 'Luna', album_id: 41, album: 'Midnight Tape', duration: 120, available: true },
    { id: 4102, title: 'Missing Cut', artist: 'Luna', album_id: 41, album: 'Midnight Tape', duration: 120, available: false },
    { id: 4103, title: 'Outro', artist: 'Luna', album_id: 41, album: 'Midnight Tape', duration: 120, available: true },
  ];

  const favoriteCalls = [];
  globalThis.fetch = async (url, opts = {}) => {
    if (url === '/api/albums/41') return { ok: true, status: 200, json: async () => albumTracks };
    if (url === '/api/favorites/ids') return { ok: true, status: 200, json: async () => ({ track_ids: [], album_ids: [], artist_ids: [] }) };
    if (url === '/api/favorites/album/41' && opts.method === 'POST') {
      favoriteCalls.push(41);
      return { ok: true, status: 200, json: async () => ({ starred: true }) };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };

  let player;
  let favorites;
  const openedAlbums = [];
  const openedArtists = [];
  const addedToPlaylist = [];

  function Probe() {
    player = usePlayer();
    favorites = useFavorites();
    return null;
  }

  const view = await render(
    <FavoritesProvider>
      <PlayerProvider>
        <AlbumActionsProvider
          value={{
            onAddToPlaylist: (tracks) => addedToPlaylist.push(tracks),
            onGoToAlbum: (a) => openedAlbums.push(a),
            onGoToArtist: (ar) => openedArtists.push(ar),
          }}
        >
          <Probe />
          <AlbumCard album={album1} onClick={(a) => openedAlbums.push(a)} onArtistClick={(ar) => openedArtists.push(ar)} />
          <AlbumCard album={album2} onClick={(a) => openedAlbums.push(a)} onArtistClick={(ar) => openedArtists.push(ar)} />
        </AlbumActionsProvider>
      </PlayerProvider>
    </FavoritesProvider>
  );

  try {
    // Seed an active queue of [100, 101] with index 0 playing.
    const existing = [
      { id: 100, title: 'Current Song', artist: 'Other', duration: 180, available: true },
      { id: 101, title: 'Later Song', artist: 'Other', duration: 180, available: true },
    ];
    await React.act(async () => {
      player.playTrack(existing[0], existing);
    });

    const cards = view.container.findAll((el) => el.className?.split(' ').includes('shelf-album'));
    assert.equal(cards.length, 2);

    const rightClick = async (card, x = 200, y = 180) => {
      await React.act(async () => {
        getReactProps(card).onContextMenu({
          clientX: x,
          clientY: y,
          preventDefault() {},
          stopPropagation() {},
        });
      });
    };

    // Right-click album 1 -> Play Next inserts playable album tracks right after index 0
    await rightClick(cards[0]);
    let menu = named(document.body, 'Actions for Midnight Tape');
    assert.ok(menu);
    await click(menu.find((el) => el.tagName === 'BUTTON' && el.textContent === 'Play Next'));
    await flushAsync();
    assert.deepEqual(
      player.queue.map((t) => t.id),
      [100, 4101, 4103, 101],
      'Play Next inserts only playable album tracks immediately after the current track'
    );

    // Right-click album 1 -> Add to Queue appends playable tracks to the end
    await rightClick(cards[0]);
    menu = named(document.body, 'Actions for Midnight Tape');
    await click(menu.find((el) => el.tagName === 'BUTTON' && el.textContent === 'Add to Queue'));
    await flushAsync();
    assert.deepEqual(player.queue.map((t) => t.id), [100, 4101, 4103, 101, 4101, 4103]);

    // Right-click album 1 -> Add to Playlist forwards playable album tracks
    await rightClick(cards[0]);
    menu = named(document.body, 'Actions for Midnight Tape');
    await click(menu.find((el) => el.tagName === 'BUTTON' && el.textContent === 'Add to Playlist'));
    await flushAsync();
    assert.equal(addedToPlaylist.length, 1);
    assert.deepEqual(addedToPlaylist[0].map((t) => t.id), [4101, 4103]);

    // Right-click album 1 -> Like Album toggles favorite
    await rightClick(cards[0]);
    menu = named(document.body, 'Actions for Midnight Tape');
    await click(menu.find((el) => el.tagName === 'BUTTON' && el.textContent === 'Like Album'));
    await flushAsync();
    assert.equal(favorites.isAlbumStarred(41), true);
    assert.deepEqual(favoriteCalls, [41]);

    // Right-click album 1 -> Go to Artist & Open Album
    await rightClick(cards[0]);
    menu = named(document.body, 'Actions for Midnight Tape');
    await click(menu.find((el) => el.tagName === 'BUTTON' && el.textContent === 'Go to Artist'));
    assert.deepEqual(openedArtists.at(-1), { id: 9, name: 'Luna' });

    await rightClick(cards[0]);
    menu = named(document.body, 'Actions for Midnight Tape');
    await click(menu.find((el) => el.tagName === 'BUTTON' && el.textContent === 'Open Album'));
    assert.equal(openedAlbums.at(-1).id, 41);

    // Right-click album 1 -> View Cover opens CoverModal
    await rightClick(cards[0]);
    menu = named(document.body, 'Actions for Midnight Tape');
    await click(menu.find((el) => el.tagName === 'BUTTON' && el.textContent === 'View Cover'));
    assert.ok(named(document.body, 'Album artwork'));
    await click(named(document.body, 'Close dialog'));

    // Opening album 2's menu closes album 1's menu automatically
    await rightClick(cards[0]);
    assert.ok(named(document.body, 'Actions for Midnight Tape'));
    await rightClick(cards[1]);
    assert.equal(named(document.body, 'Actions for Midnight Tape'), null);
    assert.ok(named(document.body, 'Actions for Second Tape'));

    // Escape closes the open menu
    await React.act(async () => {
      window.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {} });
    });
    assert.equal(named(document.body, 'Actions for Second Tape'), null);
  } finally {
    await view.unmount();
  }
});

test('full player renders compact icon switcher, hides desktop header after idle, and reveals on mouse move', async () => {
  window.innerWidth = 1440;
  globalThis.fetch = async (url) => {
    if (url.startsWith('/api/lyrics')) {
      return { ok: true, status: 200, json: async () => ({ synced: true, lyrics: '[00:01]Line one', source: 'local' }) };
    }
    return { ok: true, status: 200, json: async () => ({ track_ids: [], album_ids: [], artist_ids: [] }) };
  };

  let player;
  function Probe() {
    player = usePlayer();
    return null;
  }

  const view = await render(
    <FavoritesProvider>
      <PlayerProvider>
        <Probe />
        <LyricsModal />
      </PlayerProvider>
    </FavoritesProvider>
  );

  try {
    await React.act(async () => {
      player.playTrack({ id: 5501, title: 'Chrome Song', artist: 'Artist', duration: 180 });
      player.setPlayerView('artwork');
      player.setIsLyricsOpen(true);
    });
    await flushAsync();

    const full = () => byClass(view.container, 'full-player');
    const switcher = byClass(full(), 'player-view-switch');
    const buttons = switcher.findAll((el) => el.tagName === 'BUTTON');
    assert.equal(buttons.length, 3);
    assert.deepEqual(buttons.map((b) => b.getAttribute('aria-label')), ['Artwork', 'Lyrics', 'Queue']);
    assert.deepEqual(buttons.map((b) => b.textContent), ['Artwork', 'Lyrics', 'Queue']);

    // Initially visible
    assert.equal(full().className.includes('is-chrome-hidden'), false);

    // Mouse leave schedules quick hide (500ms) -> becomes hidden
    await React.act(async () => {
      getReactProps(full()).onMouseLeave();
    });
    await flushAsync(650);
    assert.equal(full().className.includes('is-chrome-hidden'), true);

    // Mouse move reveals header immediately
    await React.act(async () => {
      getReactProps(full()).onMouseMove();
    });
    assert.equal(full().className.includes('is-chrome-hidden'), false);

    // Switch to Queue and back to Lyrics
    await click(buttons[2]);
    assert.equal(player.playerView, 'queue');
    await click(buttons[1]);
    assert.equal(player.playerView, 'lyrics');
  } finally {
    await view.unmount();
  }
});

test('cover radius CSS variable only applies to player surfaces while library cards keep fixed subtle radii', () => {
  const css = fs.readFileSync(path.resolve(process.cwd(), 'src/mix.css'), 'utf8');
  assert.match(css, /\.album-artwork\s*\{\s*border-radius:\s*8px\s*!important;\s*\}/);
  assert.match(css, /\.album-detail-cover\s*\{\s*border-radius:\s*10px\s*!important;\s*\}/);
  assert.match(css, /\.playback-art,\s*\.np-next-art\s*\{\s*border-radius:\s*6px;\s*\}/);
  assert.match(css, /\.np-artwork\s*\{[^}]*border-radius:\s*var\(--cover-radius,\s*16px\)/);
  assert.match(css, /\.full-player-cover\s*\{[^}]*border-radius:\s*var\(--cover-radius-lg,\s*24px\)/);
  // Header never animates parent opacity (prevents Chromium backdrop-filter dark flash)
  // and uses :focus-visible (not :focus-within) so mouse clicks do not pin the chrome open.
  assert.doesNotMatch(css, /\.full-player\.is-chrome-hidden\s+\.full-player-header(?::not\([^)]*\))?\s*\{[^}]*opacity:/);
  assert.doesNotMatch(css, /\.full-player\.is-chrome-hidden\s+\.full-player-header:not\(:focus-within\)/);
  assert.match(css, /\.full-player\.is-chrome-hidden\s+\.full-player-header:not\(:has\(:focus-visible\)\)\s*>\s*\.player-view-switch/);
  assert.match(css, /\.full-player\s+\.sleep-trigger\s*\{\s*color:\s*rgba\(255,\s*255,\s*255,\s*\.92\)/);
});

test('HomeView On repeat tiles support right-click context menus for Liked songs and albums', async () => {
  const origGetComputedStyle = globalThis.getComputedStyle;
  const origResizeObserver = globalThis.ResizeObserver;
  globalThis.getComputedStyle = () => ({ gridTemplateColumns: '180px 180px 180px' });
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };

  const recentAlbum = { id: 81, title: 'early life crisis', artist: 'Artist A', artist_id: 3, last_played_at: '2026-12-08T10:00:00Z', play_count: 5 };
  const likedTracks = [
    { id: 901, title: 'Liked One', artist: 'Artist A', duration: 150, available: true },
    { id: 902, title: 'Liked Two', artist: 'Artist B', duration: 160, available: true },
  ];
  globalThis.fetch = async (url) => {
    if (url.startsWith('/api/albums?')) return { ok: true, status: 200, json: async () => ({ albums: [recentAlbum] }) };
    if (url === '/api/albums/81') return { ok: true, status: 200, json: async () => [likedTracks[0]] };
    if (url.startsWith('/api/favorites?')) return { ok: true, status: 200, json: async () => ({ tracks: likedTracks }) };
    if (url === '/api/favorites/ids') return { ok: true, status: 200, json: async () => ({ track_ids: [901, 902], album_ids: [], artist_ids: [] }) };
    if (url.startsWith('/api/genres')) return { ok: true, status: 200, json: async () => [] };
    if (url.startsWith('/api/tracks?')) return { ok: true, status: 200, json: async () => ({ tracks: [] }) };
    return { ok: true, status: 200, json: async () => ({}) };
  };

  let player;
  function Probe() { player = usePlayer(); return null; }
  const view = await render(
    <FavoritesProvider>
      <PlayerProvider>
        <AlbumActionsProvider value={{ onAddToPlaylist: () => {}, onGoToAlbum: () => {}, onGoToArtist: () => {} }}>
          <Probe />
          <HomeView onAlbumClick={() => {}} onArtistClick={() => {}} onNavigate={() => {}} />
        </AlbumActionsProvider>
      </PlayerProvider>
    </FavoritesProvider>
  );

  try {
    await flushAsync();
    const tiles = view.container.findAll((el) => el.className?.split(' ').includes('repeat-item'));
    assert.ok(tiles.length >= 2);

    // Right-click Liked songs tile -> Add to Queue
    await React.act(async () => {
      getReactProps(tiles[0]).onContextMenu({ clientX: 120, clientY: 120, preventDefault() {}, stopPropagation() {} });
    });
    const likedMenu = named(document.body, 'Actions for Liked songs');
    assert.ok(likedMenu);
    await click(likedMenu.find((el) => el.tagName === 'BUTTON' && el.textContent === 'Add to Queue'));
    await flushAsync();
    assert.deepEqual(player.queue.map((t) => t.id), [901, 902]);

    // Right-click album repeat tile ("early life crisis") -> opens album menu
    await React.act(async () => {
      getReactProps(tiles[1]).onContextMenu({ clientX: 300, clientY: 120, preventDefault() {}, stopPropagation() {} });
    });
    assert.ok(named(document.body, 'Actions for early life crisis'));
  } finally {
    globalThis.getComputedStyle = origGetComputedStyle;
    globalThis.ResizeObserver = origResizeObserver;
    await view.unmount();
  }
});

test('LyricsContent snaps scroll to top immediately on track change and auto-copies selected lyrics without seeking', async () => {
  const scrollHistory = [];
  const origScrollTo = DOMNode.prototype.scrollTo;
  DOMNode.prototype.scrollTo = function (opts) {
    scrollHistory.push(opts);
    if (opts && typeof opts.top === 'number') this.scrollTop = opts.top;
  };
  const copied = [];
  const origClipboard = navigator.clipboard;
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async (txt) => { copied.push(txt); } },
  });
  let clearedSelection = 0;
  const origGetSelection = window.getSelection;
  let mockSelectedText = '';
  window.getSelection = () => ({
    toString: () => mockSelectedText,
    anchorNode: null,
    removeAllRanges: () => { clearedSelection++; mockSelectedText = ''; },
  });

  globalThis.fetch = async (url) => {
    if (url.startsWith('/api/lyrics')) {
      const id = new URL(url, 'http://localhost').searchParams.get('id');
      if (id === '8801') {
        return { ok: true, status: 200, json: async () => ({ synced: true, source: 'local', lyrics: '[00:01]Track A first\n[00:10]Track A last' }) };
      }
      return { ok: true, status: 200, json: async () => ({ synced: true, source: 'local', lyrics: '[00:15]Track B first line after intro' }) };
    }
    return { ok: true, status: 200, json: async () => ({ track_ids: [], album_ids: [], artist_ids: [] }) };
  };

  let player;
  function Probe() { player = usePlayer(); return null; }
  const view = await render(
    <FavoritesProvider>
      <PlayerProvider>
        <Probe />
        <LyricsModal />
      </PlayerProvider>
    </FavoritesProvider>
  );

  try {
    await React.act(async () => {
      player.playTrack({ id: 8801, title: 'Song A', artist: 'Artist', duration: 60 });
      player.setPlayerView('lyrics');
      player.setIsLyricsOpen(true);
    });
    await flushAsync();

    // Simulate scrolled down near bottom of Song A
    const scrollEl = byClass(view.container, 'lyrics-scroll');
    scrollEl.scrollTop = 900;
    scrollHistory.length = 0;

    // Switch to Song B (whose first line starts at 00:15, so active is -1 at t=0)
    await React.act(async () => {
      player.playTrack({ id: 8802, title: 'Song B', artist: 'Artist', duration: 60 });
    });
    await flushAsync();

    const nextScrollEl = byClass(view.container, 'lyrics-scroll');
    assert.equal(nextScrollEl.scrollTop, 0, 'Lyrics container resets scrollTop to 0 immediately on track change');
    assert.ok(
      scrollHistory.some((call) => call && call.top === 0 && call.behavior === 'instant'),
      'Track switch performs an instant scroll to top instead of flying up later'
    );

    // Selecting text on lyrics auto-copies without seeking audio
    const audio = player.audioRef.current;
    audio.currentTime = 2;
    mockSelectedText = 'Track B first line';
    await React.act(async () => {
      getReactProps(nextScrollEl).onMouseUp();
    });
    const lineBtn = view.container.find((el) => el.getAttribute('role') === 'button' && el.textContent.includes('Track B first line'));
    await click(lineBtn);
    await flushAsync(220);
    assert.equal(copied[0], 'Track B first line');
    assert.equal(audio.currentTime, 2, 'Selecting lyrics does not accidentally seek playback');
    assert.ok(clearedSelection >= 1);

    // Right-click on a lyric line copies that single line
    await React.act(async () => {
      getReactProps(lineBtn).onContextMenu({ preventDefault() {}, stopPropagation() {} });
    });
    await flushAsync();
    assert.equal(copied.at(-1), 'Track B first line after intro');
  } finally {
    DOMNode.prototype.scrollTo = origScrollTo;
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: origClipboard });
    window.getSelection = origGetSelection;
    await view.unmount();
  }
});

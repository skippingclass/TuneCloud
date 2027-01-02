import './setup.js';
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';

import {
  createTestDOM,
  render,
  flushAsync,
  changeInput,
  click,
  focusInput,
  getReactProps,
} from './setup.js';
import { setAuthToken } from '../src/api.js';
import { PlayerProvider } from '../src/context/PlayerContext.jsx';
import { FavoritesProvider } from '../src/context/FavoritesContext.jsx';
import { SearchView } from '../src/views/SearchView.jsx';
import { Header } from '../src/components/layout/Header.jsx';
import {
  pickTopResult,
  loadRecentSearches,
  saveRecentSearch,
  removeRecentSearch,
  clearRecentSearches,
} from '../src/utils/search.js';

describe('search utilities', () => {
  beforeEach(() => {
    createTestDOM();
  });

  it('pickTopResult prioritizes exact match across entity types and breaks ties Artist > Album > Track', () => {
    const sample = {
      artists: [{ id: 1, name: 'Radiohead' }],
      albums: [{ id: 2, title: 'OK Computer', artist: 'Radiohead' }],
      tracks: [{ id: 3, title: 'Creep', artist: 'Radiohead' }],
    };

    assert.equal(pickTopResult(sample, 'radiohead')?.type, 'artist');
    assert.equal(pickTopResult(sample, 'ok computer')?.type, 'album');
    assert.equal(pickTopResult(sample, 'creep')?.type, 'track');

    // Exact tie: same normalized text across all 3 -> Artist wins
    const tie = {
      artists: [{ id: 1, name: 'Blur' }],
      albums: [{ id: 2, title: 'Blur' }],
      tracks: [{ id: 3, title: 'Blur' }],
    };
    assert.equal(pickTopResult(tie, 'blur')?.type, 'artist');
  });

  it('recent searches store rich entities (track, album, artist), ignore raw query strings, dedupe, cap at 12, remove, and clear', () => {
    clearRecentSearches();
    assert.deepEqual(loadRecentSearches(), []);

    // Ignores raw partial query strings so typing never pollutes recents
    saveRecentSearch('pro');
    saveRecentSearch('sorr');
    assert.deepEqual(loadRecentSearches(), []);

    for (let i = 1; i <= 14; i++) {
      saveRecentSearch({
        type: 'track',
        item: { id: i, title: `Song ${i}`, artist: `Artist ${i}`, cover_path: `c${i}.jpg` },
      });
    }
    saveRecentSearch({ type: 'album', item: { id: 99, title: 'MUSIC', artist: 'Playboi Carti' } });
    saveRecentSearch({ type: 'artist', item: { id: 77, name: 'Yeat' } });

    const list = loadRecentSearches();
    assert.equal(list.length, 12);
    assert.equal(list[0].key, 'artist:77');
    assert.equal(list[0].title, 'Yeat');
    assert.equal(list[1].key, 'album:99');
    assert.equal(list[1].subtitle, 'Playboi Carti');

    // Re-saving moves to front without duplicating
    saveRecentSearch({ type: 'album', item: { id: 99, title: 'MUSIC', artist: 'Playboi Carti' } });
    const deduped = loadRecentSearches();
    assert.equal(deduped.length, 12);
    assert.equal(deduped[0].key, 'album:99');
    assert.equal(deduped.filter((r) => r.key === 'album:99').length, 1);

    removeRecentSearch('album:99');
    assert.equal(loadRecentSearches().some((r) => r.key === 'album:99'), false);

    clearRecentSearches();
    assert.deepEqual(loadRecentSearches(), []);
  });
});

describe('SearchView and Header redesign', () => {
  beforeEach(() => {
    createTestDOM();
    setAuthToken('user-jwt');
  });

  it('SearchView caps Songs to 5 on All tab, switches to Tracks tab with 15-row initial cap, and expands on demand', async () => {
    const manyTracks = Array.from({ length: 20 }, (_, i) => ({
      id: i + 1,
      title: `Pulse Track ${i + 1}`,
      artist: 'Pulse Artist',
      album: 'Pulse LP',
      duration: 180 + i,
      format: 'flac',
      available: true,
    }));

    globalThis.fetch = (url) => {
      if (url.startsWith('/api/search')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            tracks: manyTracks,
            albums: [{ id: 10, title: 'Pulse LP', artist: 'Pulse Artist', year: 2024 }],
            artists: [{ id: 100, name: 'Pulse Artist', album_count: 1, track_count: 20 }],
          }),
        });
      }
      if (url.startsWith('/api/genres')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => [] });
      }
      if (url.startsWith('/api/spotify/artist')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ found: false }) });
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
    };

    const view = await render(
      <FavoritesProvider>
        <PlayerProvider>
          <SearchView initialQuery="pulse artist" />
        </PlayerProvider>
      </FavoritesProvider>,
    );

    try {
      await flushAsync(340);

      // All tab: Top Result is Pulse Artist, Songs shows only 5 compact rows (not 20)
      assert.match(view.container.textContent, /Top result/);
      assert.match(view.container.textContent, /Pulse Track 1/);
      assert.match(view.container.textContent, /Pulse Track 5/);
      assert.doesNotMatch(view.container.textContent, /Pulse Track 6/);

      // Click "See all (20)" -> switches to Tracks tab showing 15 rows initially
      const seeAllBtn = view.container.find(
        (el) => el.tagName === 'BUTTON' && el.textContent.includes('See all (20)'),
      );
      assert.ok(seeAllBtn, 'Expected See all (20) button on All tab');
      await click(seeAllBtn);
      await flushAsync(20);

      assert.match(view.container.textContent, /Pulse Track 15/);
      assert.doesNotMatch(view.container.textContent, /Pulse Track 16/);

      // Click "Show all 20 tracks" -> reveals remaining rows
      const expandBtn = view.container.find(
        (el) => el.tagName === 'BUTTON' && el.textContent.includes('Show all 20 tracks'),
      );
      assert.ok(expandBtn, 'Expected Show all 20 tracks button on Tracks tab');
      await click(expandBtn);
      await flushAsync(20);

      assert.match(view.container.textContent, /Pulse Track 20/);
    } finally {
      await view.unmount();
    }
  });

  it('Header hides quick search input on search view and supports arrow/Enter selection on other views', async () => {
    let selectedArtist = null;

    globalThis.fetch = (url) => {
      if (url.startsWith('/api/search')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            artists: [{ id: 7, name: 'Boards of Canada' }],
            albums: [],
            tracks: [],
          }),
        });
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
    };

    const hiddenView = await render(
      <Header
        searchQuery="boards"
        onSearchChange={() => {}}
        currentView="search"
        currentViewTitle="Search Library"
      />,
    );
    assert.equal(
      hiddenView.container.find((el) => el.tagName === 'INPUT'),
      null,
      'Header should hide compact search bar when already on search view',
    );
    await hiddenView.unmount();

    function HeaderHost() {
      const [q, setQ] = React.useState('');
      return (
        <Header
          searchQuery={q}
          onSearchChange={setQ}
          onSelectArtist={(a) => {
            selectedArtist = a;
          }}
          currentView="home"
          currentViewTitle="Home"
        />
      );
    }

    const activeView = await render(<HeaderHost />);
    try {
      const input = activeView.container.find((el) => el.tagName === 'INPUT');
      assert.ok(input);
      await focusInput(input);
      await changeInput(input, 'boards');
      await flushAsync(240);

      assert.match(activeView.container.textContent, /Boards of Canada/);

      await React.act(async () => {
        getReactProps(input).onKeyDown({ key: 'ArrowDown', preventDefault() {} });
      });
      await React.act(async () => {
        getReactProps(input).onKeyDown({ key: 'Enter', preventDefault() {} });
      });
      await flushAsync(20);

      assert.deepEqual(selectedArtist, { id: 7, name: 'Boards of Canada' });
    } finally {
      await activeView.unmount();
    }
  });
});

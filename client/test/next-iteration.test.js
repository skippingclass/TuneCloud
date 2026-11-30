import './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { createTestDOM, render, flushAsync, click } from './setup.js';
import { groupTracksByDisc } from '../src/utils/discs.js';
import { AlbumDetailView } from '../src/views/AlbumDetailView.jsx';
import { CoverModal, computeCoverModalBoxStyle, resolveCoverModalUrl } from '../src/components/modals/CoverModal.jsx';
import { APPEARANCE_DEFAULTS } from '../src/context/ThemeContext.jsx';
import { PlayerProvider, usePlayer } from '../src/context/PlayerContext.jsx';
import { FavoritesProvider } from '../src/context/FavoritesContext.jsx';
import { setAuthToken } from '../src/api.js';

const wrap = (node) => (
  <FavoritesProvider>
    <PlayerProvider>{node}</PlayerProvider>
  </FavoritesProvider>
);
const reply = (value) => ({ ok: true, json: async () => value });

test('groupTracksByDisc separates multi-disc releases, resolves subtitles, and ignores single-disc albums', () => {
  const single = groupTracksByDisc([
    { id: 1, title: 'A', disc_number: 1, duration: 120 },
    { id: 2, title: 'B', disc_number: null, duration: 180 },
  ]);
  assert.equal(single.isMultiDisc, false);
  assert.equal(single.discs.length, 1);
  assert.equal(single.discs[0].duration, 300);

  const multi = groupTracksByDisc([
    { id: 10, title: 'Encore Intro', disc_number: 2, duration: 90, metadata: { discSubtitle: 'ENCORE' } },
    { id: 1, title: 'Bass 1', disc_number: 1, duration: 150, metadata: { discSubtitle: 'REST IN BASS' } },
    { id: 2, title: 'Bass 2', disc_number: 1, duration: 150, metadata: { discSubtitle: 'REST IN BASS' } },
    { id: 11, title: 'Encore Outro', disc_number: 2, duration: 110, metadata: { discSubtitle: 'ENCORE' } },
  ]);
  assert.equal(multi.isMultiDisc, true);
  assert.deepEqual(
    multi.discs.map((d) => ({ discNumber: d.discNumber, subtitle: d.subtitle, count: d.trackCount, duration: d.duration })),
    [
      { discNumber: 1, subtitle: 'REST IN BASS', count: 2, duration: 300 },
      { discNumber: 2, subtitle: 'ENCORE', count: 2, duration: 200 },
    ]
  );
});

test('AlbumDetailView renders disc headers and per-disc playback for multi-disc albums only', async () => {
  createTestDOM();
  setAuthToken(null);
  let player;
  function Probe() {
    player = usePlayer();
    return null;
  }

  const multiTracks = [
    { id: 1, title: 'Track D1-1', disc_number: 1, track_number: 1, duration: 140, artist: 'Che', album_id: 50, album: 'REST IN BASS: ENCORE', metadata: { discSubtitle: 'REST IN BASS' } },
    { id: 2, title: 'Track D1-2', disc_number: 1, track_number: 2, duration: 160, artist: 'Che', album_id: 50, album: 'REST IN BASS: ENCORE', metadata: { discSubtitle: 'REST IN BASS' } },
    { id: 3, title: 'Track D2-1', disc_number: 2, track_number: 1, duration: 130, artist: 'Che', album_id: 50, album: 'REST IN BASS: ENCORE', metadata: { discSubtitle: 'ENCORE' } },
  ];

  globalThis.fetch = async (url) => {
    if (url === '/api/albums/50') return reply(multiTracks);
    if (url.startsWith('/api/albums?')) return reply({ albums: [], total: 0 });
    return reply({});
  };

  const view = await render(
    wrap(
      <>
        <Probe />
        <AlbumDetailView album={{ id: 50, title: 'REST IN BASS: ENCORE', artist: 'Che', artist_id: 7 }} />
      </>
    )
  );
  try {
    await flushAsync();
    assert.ok(view.container.textContent.includes('2 discs'));
    const headers = view.container.findAll((el) => el.className?.includes('disc-header-row'));
    assert.equal(headers.length, 2);
    assert.ok(headers[0].textContent.includes('Disc 1'));
    assert.ok(headers[0].textContent.includes('REST IN BASS'));
    assert.ok(headers[1].textContent.includes('Disc 2'));
    assert.ok(headers[1].textContent.includes('ENCORE'));

    const playDisc2 = view.container.find((el) => el.tagName === 'BUTTON' && el.getAttribute('aria-label') === 'Play Disc 2');
    assert.ok(playDisc2);
    await click(playDisc2);
    await flushAsync();
    assert.deepEqual(player.queue.map((t) => t.id), [3]);
  } finally {
    await view.unmount();
  }

  // Single-disc album renders no disc header rows.
  globalThis.fetch = async (url) => {
    if (url === '/api/albums/51') {
      return reply([
        { id: 11, title: 'Solo 1', disc_number: 1, track_number: 1, duration: 120, artist: 'Che', album_id: 51 },
        { id: 12, title: 'Solo 2', disc_number: 1, track_number: 2, duration: 120, artist: 'Che', album_id: 51 },
      ]);
    }
    return reply({ albums: [], total: 0 });
  };
  const singleView = await render(wrap(<AlbumDetailView album={{ id: 51, title: 'Single Disc', artist: 'Che', artist_id: 7 }} />));
  try {
    await flushAsync();
    assert.equal(singleView.container.findAll((el) => el.className?.includes('disc-header-row')).length, 0);
    assert.ok(!singleView.container.textContent.includes('discs'));
  } finally {
    await singleView.unmount();
  }
});

test('CoverModal scales 500x500 and 1000x1000 covers uniformly while preserving non-square aspect ratios', async () => {
  const smallSquare = computeCoverModalBoxStyle({ width: 500, height: 500 });
  const largeSquare = computeCoverModalBoxStyle({ width: 1000, height: 1000 });
  assert.deepEqual(smallSquare, largeSquare);

  const landscape = computeCoverModalBoxStyle({ width: 800, height: 400 });
  assert.ok(landscape.width.includes('* 2'));
  assert.ok(landscape.height.includes('/ 2'));

  assert.equal(resolveCoverModalUrl('/api/cover/album_1.jpg'), '/api/cover/album_1.jpg');
  assert.equal(resolveCoverModalUrl('https://cdn.example.com/artist.jpg'), 'https://cdn.example.com/artist.jpg');

  createTestDOM();
  setAuthToken(null);
  const view = await render(
    <CoverModal coverPath="/api/cover/album_1.jpg" title="Test Cover" artist="Che" year={2025} onClose={() => {}} />
  );
  try {
    await flushAsync();
    const frame = document.body.find((el) => el.className?.includes('cover-modal-frame'));
    assert.ok(frame);
    assert.equal(frame.style.width, smallSquare.width);
    assert.equal(frame.style.height, smallSquare.height);
    const img = frame.find((el) => el.tagName === 'IMG');
    assert.ok(img);
    assert.ok(img.className.includes('w-full') && img.className.includes('h-full'));
    const fullSizeLink = document.body.find((el) => el.tagName === 'A' && el.getAttribute('href') === '/api/cover/album_1.jpg');
    assert.ok(fullSizeLink);
    assert.equal(fullSizeLink.getAttribute('target'), '_blank');
    assert.equal(fullSizeLink.getAttribute('download'), null);
    assert.equal(APPEARANCE_DEFAULTS.lyricsGlow, true);
  } finally {
    await view.unmount();
  }
});

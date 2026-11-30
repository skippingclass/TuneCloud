import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  isSafeAppleMediaUrl,
  plainAlbumName,
  rankAlbums,
  extractVideoUrlsFromHtml,
  parseMasterPlaylist,
  selectBestVariant,
  extractMp4FromVariantPlaylist,
  getAlbumMotionMeta,
  resolveAlbumMotionFile,
} from '../src/motion-cover.js';

function makeFakeMp4Buffer(size = 4096) {
  const buf = Buffer.alloc(size);
  buf.writeUInt32BE(24, 0);
  buf.write('ftypisom', 4, 'ascii');
  for (let i = 12; i < size; i++) buf[i] = i % 251;
  return buf;
}

test('isSafeAppleMediaUrl permits Apple/mzstatic HTTPS URLs and blocks SSRF targets', () => {
  assert.equal(isSafeAppleMediaUrl('https://music.apple.com/us/album/whole-lotta-red/1546163603'), true);
  assert.equal(isSafeAppleMediaUrl('https://itunes.apple.com/search?term=test'), true);
  assert.equal(isSafeAppleMediaUrl('https://mvod.itunes.apple.com/itunes-assets/test.m3u8'), true);
  assert.equal(isSafeAppleMediaUrl('https://is1-ssl.mzstatic.com/image/test.mp4'), true);

  assert.equal(isSafeAppleMediaUrl('http://music.apple.com/us/album/1'), false);
  assert.equal(isSafeAppleMediaUrl('https://evil.example.com/music.apple.com/test.m3u8'), false);
  assert.equal(isSafeAppleMediaUrl('https://127.0.0.1/test.mp4'), false);
  assert.equal(isSafeAppleMediaUrl('https://user:pass@music.apple.com/test'), false);
  assert.equal(isSafeAppleMediaUrl('https://music.apple.com:8443/test'), false);
  assert.equal(isSafeAppleMediaUrl('file:///etc/passwd'), false);
});

test('plainAlbumName strips edition suffixes and rankAlbums enforces strict edition matching so deluxe/encore covers never cross-match', () => {
  assert.equal(plainAlbumName('Whole Lotta Red (Deluxe Edition)'), 'Whole Lotta Red');
  assert.equal(plainAlbumName('Miss The Rage - Single'), 'Miss The Rage');
  assert.equal(plainAlbumName('Random Access Memories [Remastered] (Bonus Version)'), 'Random Access Memories');

  const hits = [
    { url: 'https://music.apple.com/us/album/no-name/111', name: 'No Name', artist: 'Jack White', explicit: true },
    { url: 'https://music.apple.com/us/album/whole-lotta-red/222', name: 'Whole Lotta Red', artist: 'Playboi Carti', explicit: false },
    { url: 'https://music.apple.com/us/album/whole-lotta-red-explicit/333', name: 'Whole Lotta Red', artist: 'Playboi Carti', explicit: true },
    { url: 'https://music.apple.com/us/album/whole-lotta-red-deluxe/444', name: 'Whole Lotta Red (Deluxe)', artist: 'Playboi Carti', explicit: true },
    { url: 'https://music.apple.com/us/album/whole-lotta-red-dup/333', name: 'Whole Lotta Red', artist: 'Playboi Carti', explicit: true },
  ];

  // Standard edition matches standard (and explicit/single format tags), never pulling Deluxe artwork.
  const ranked = rankAlbums(hits, 'Playboi Carti', 'Whole Lotta Red');
  assert.deepEqual(ranked, [
    'https://music.apple.com/us/album/whole-lotta-red-explicit/333',
    'https://music.apple.com/us/album/whole-lotta-red/222',
  ]);

  // Deluxe / Encore edition never falls back to the standard album's artwork.
  const cheHits = [
    { url: 'https://music.apple.com/us/album/rest-in-bass/1825919475', name: 'REST IN BASS', artist: 'Che', explicit: true },
    { url: 'https://music.apple.com/us/album/rest-in-bass-encore/1860438163', name: 'REST IN BASS: ENCORE', artist: 'Che', explicit: true },
  ];
  assert.deepEqual(rankAlbums(cheHits, 'Che', 'REST IN BASS: ENCORE'), [
    'https://music.apple.com/us/album/rest-in-bass-encore/1860438163',
  ]);
  assert.deepEqual(rankAlbums(cheHits, 'Che', 'REST IN BASS'), [
    'https://music.apple.com/us/album/rest-in-bass/1825919475',
  ]);
});

test('extractVideoUrlsFromHtml extracts both square amp-ambient-video and motionDetailTall streams', () => {
  const html = `
    <amp-ambient-video src="https://mvod.itunes.apple.com/itunes-assets/HLSMusic126/v4/sq/P1_default.m3u8"></amp-ambient-video>
    <script>{"motionDetailTall":{"video":"https:\\/\\/mvod.itunes.apple.com\\/itunes-assets\\/HLSMusic126\\/v4\\/tl\\/P2_default.m3u8"}}</script>
  `;
  const { squareM3u8, tallM3u8 } = extractVideoUrlsFromHtml(html);
  assert.equal(squareM3u8, 'https://mvod.itunes.apple.com/itunes-assets/HLSMusic126/v4/sq/P1_default.m3u8');
  assert.equal(tallM3u8, 'https://mvod.itunes.apple.com/itunes-assets/HLSMusic126/v4/tl/P2_default.m3u8');
});

test('parseMasterPlaylist + selectBestVariant prefers H.264 (avc1) near 960px over HEVC and resolves MP4', () => {
  const master = `
#EXTM3U
#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=262163,CODECS="avc1.64001f",RESOLUTION=360x360
https://mvod.itunes.apple.com/v4/a/360.m3u8
#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=2109784,CODECS="avc1.64001f",RESOLUTION=768x768
https://mvod.itunes.apple.com/v4/a/768.m3u8
#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=3100000,CODECS="avc1.640020",RESOLUTION=1080x1080
https://mvod.itunes.apple.com/v4/a/1080.m3u8
#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=2060224,CODECS="hvc1.2.20000000.L123.B0",RESOLUTION=960x960
https://mvod.itunes.apple.com/v4/a/960_hevc.m3u8
#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=9309044,CODECS="hvc1.2.20000000.H150.B0",RESOLUTION=2160x2160
https://mvod.itunes.apple.com/v4/a/2160_hevc.m3u8
`;
  const variants = parseMasterPlaylist(master, 'https://mvod.itunes.apple.com/v4/a/master.m3u8');
  assert.equal(variants.length, 5);

  const chosen = selectBestVariant(variants, { variant: 'square' });
  assert.equal(chosen.url, 'https://mvod.itunes.apple.com/v4/a/1080.m3u8');
  assert.match(chosen.codecs, /avc1/i);

  const variantPlaylist = `
#EXTM3U
#EXT-X-MAP:URI="P1_Anull_video_1080x1080-.mp4",BYTERANGE="896@0"
#EXTINF:2.7,
#EXT-X-BYTERANGE:500000@896
P1_Anull_video_1080x1080-.mp4
`;
  const mp4Url = extractMp4FromVariantPlaylist(variantPlaylist, chosen.url);
  assert.equal(mp4Url, 'https://mvod.itunes.apple.com/v4/a/P1_Anull_video_1080x1080-.mp4');
});

test('motion cover service caches MP4 on disk, serves Range 206 via route, and memoizes misses', {
  skip: !process.env.DATABASE_URL,
}, async () => {
  const tmpCovers = await fs.mkdtemp(path.join(os.tmpdir(), 'tunecloud-motion-covers-'));
  const prevCoversDir = process.env.COVERS_DIR;
  const prevLookup = process.env.MOTION_COVER_LOOKUP;
  process.env.COVERS_DIR = tmpCovers;
  process.env.MOTION_COVER_LOOKUP = 'true';

  const { default: db, initDb } = await import('../src/db.js');
  const { buildApp } = await import('../src/index.js');
  await initDb();

  const artistRes = await db.query(
    `INSERT INTO artists (name) VALUES ($1) RETURNING id`,
    [`MotionTestArtist_${Date.now()}`]
  );
  const artistId = artistRes.rows[0].id;

  const hitAlbumRes = await db.query(
    `INSERT INTO albums (title, artist_id) VALUES ($1, $2) RETURNING id`,
    ['Motion Test LP', artistId]
  );
  const hitAlbumId = hitAlbumRes.rows[0].id;

  const missAlbumRes = await db.query(
    `INSERT INTO albums (title, artist_id) VALUES ($1, $2) RETURNING id`,
    ['Static Only LP', artistId]
  );
  const missAlbumId = missAlbumRes.rows[0].id;

  const fakeSquareMp4 = makeFakeMp4Buffer(4096);
  const fakeTallMp4 = makeFakeMp4Buffer(3072);
  let fetchCalls = 0;

  const mockFetch = async (url) => {
    fetchCalls++;
    const u = String(url);
    if (u.startsWith('https://itunes.apple.com/search')) {
      if (u.includes('Static')) {
        return new Response(JSON.stringify({ results: [] }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          results: [
            {
              wrapperType: 'collection',
              collectionName: 'Motion Test LP',
              artistName: `MotionTestArtist_${artistRes.rows[0].id}`,
              collectionViewUrl: 'https://music.apple.com/us/album/motion-test-lp/999888777?uo=4',
              collectionExplicitness: 'explicit',
            },
          ],
        }),
        { status: 200 }
      );
    }
    if (u.startsWith('https://music.apple.com/us/search')) {
      return new Response('<html></html>', { status: 200 });
    }
    if (u === 'https://music.apple.com/us/album/motion-test-lp/999888777') {
      return new Response(
        `<amp-ambient-video src="https://mvod.itunes.apple.com/v4/sq/master.m3u8"></amp-ambient-video>
         <script>{"motionDetailTall":{"video":"https://mvod.itunes.apple.com/v4/tl/master.m3u8"}}</script>`,
        { status: 200 }
      );
    }
    if (u === 'https://mvod.itunes.apple.com/v4/sq/master.m3u8') {
      return new Response(
        `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000000,CODECS="avc1.64001f",RESOLUTION=768x768\nhttps://mvod.itunes.apple.com/v4/sq/v768.m3u8\n`,
        { status: 200 }
      );
    }
    if (u === 'https://mvod.itunes.apple.com/v4/sq/v768.m3u8') {
      return new Response(
        `#EXTM3U\n#EXT-X-MAP:URI="sq768-.mp4",BYTERANGE="100@0"\nsq768-.mp4\n`,
        { status: 200 }
      );
    }
    if (u === 'https://mvod.itunes.apple.com/v4/sq/sq768-.mp4') {
      return new Response(fakeSquareMp4, {
        status: 200,
        headers: { 'content-type': 'video/mp4', 'content-length': String(fakeSquareMp4.length) },
      });
    }
    if (u === 'https://mvod.itunes.apple.com/v4/tl/master.m3u8') {
      return new Response(
        `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1800000,CODECS="avc1.64001f",RESOLUTION=720x960\nhttps://mvod.itunes.apple.com/v4/tl/v720.m3u8\n`,
        { status: 200 }
      );
    }
    if (u === 'https://mvod.itunes.apple.com/v4/tl/v720.m3u8') {
      return new Response(
        `#EXTM3U\n#EXT-X-MAP:URI="tl720-.mp4",BYTERANGE="100@0"\ntl720-.mp4\n`,
        { status: 200 }
      );
    }
    if (u === 'https://mvod.itunes.apple.com/v4/tl/tl720-.mp4') {
      return new Response(fakeTallMp4, {
        status: 200,
        headers: { 'content-type': 'video/mp4', 'content-length': String(fakeTallMp4.length) },
      });
    }
    return new Response('Not found', { status: 404 });
  };

  // Match the inserted artist name exactly for rankAlbums
  await db.query('UPDATE artists SET name = $1 WHERE id = $2', [`MotionTestArtist_${artistId}`, artistId]);

  const app = await buildApp();
  try {
    const meta1 = await getAlbumMotionMeta(hitAlbumId, { fetchImpl: mockFetch });
    assert.equal(meta1.available, true);
    assert.equal(meta1.squareUrl, `/api/cover/album/${hitAlbumId}/motion.mp4?variant=square`);
    assert.equal(meta1.tallUrl, `/api/cover/album/${hitAlbumId}/motion.mp4?variant=tall`);
    assert.ok(fetchCalls > 0);

    // Second lookup must hit DB + disk cache with zero network requests.
    const callsAfterFirst = fetchCalls;
    const meta2 = await getAlbumMotionMeta(hitAlbumId, { fetchImpl: mockFetch });
    assert.deepEqual(meta2, meta1);
    assert.equal(fetchCalls, callsAfterFirst);

    // Lazy tall variant download
    const tallPath = await resolveAlbumMotionFile(hitAlbumId, { variant: 'tall', fetchImpl: mockFetch });
    assert.ok(tallPath && tallPath.endsWith(`album_${hitAlbumId}_tall.mp4`));

    // Miss lookup is persisted and not retried immediately.
    const miss1 = await getAlbumMotionMeta(missAlbumId, { fetchImpl: mockFetch });
    assert.equal(miss1.available, false);
    const callsAfterMiss = fetchCalls;
    const miss2 = await getAlbumMotionMeta(missAlbumId, { fetchImpl: mockFetch });
    assert.equal(miss2.available, false);
    assert.equal(fetchCalls, callsAfterMiss);

    // HTTP route tests: metadata + full 200 + Range 206 + invalid 416
    const metaRes = await app.inject({ method: 'GET', url: `/api/cover/album/${hitAlbumId}/motion` });
    assert.equal(metaRes.statusCode, 200);
    assert.deepEqual(metaRes.json(), meta1);

    const fullRes = await app.inject({ method: 'GET', url: `/api/cover/album/${hitAlbumId}/motion.mp4?variant=square` });
    assert.equal(fullRes.statusCode, 200);
    assert.equal(fullRes.headers['content-type'], 'video/mp4');
    assert.equal(fullRes.headers['accept-ranges'], 'bytes');
    assert.equal(fullRes.rawPayload.length, fakeSquareMp4.length);

    const rangeRes = await app.inject({
      method: 'GET',
      url: `/api/cover/album/${hitAlbumId}/motion.mp4?variant=square`,
      headers: { range: 'bytes=0-511' },
    });
    assert.equal(rangeRes.statusCode, 206);
    assert.equal(rangeRes.headers['content-range'], `bytes 0-511/${fakeSquareMp4.length}`);
    assert.equal(rangeRes.rawPayload.length, 512);
    assert.ok(rangeRes.rawPayload.equals(fakeSquareMp4.subarray(0, 512)));

    const badRangeRes = await app.inject({
      method: 'GET',
      url: `/api/cover/album/${hitAlbumId}/motion.mp4?variant=square`,
      headers: { range: 'bytes=99999-100000' },
    });
    assert.equal(badRangeRes.statusCode, 416);

    const badIdRes = await app.inject({ method: 'GET', url: '/api/cover/album/abc/motion' });
    assert.equal(badIdRes.statusCode, 400);
  } finally {
    await app.close();
    await db.query('DELETE FROM albums WHERE id IN ($1, $2)', [hitAlbumId, missAlbumId]).catch(() => {});
    await db.query('DELETE FROM artists WHERE id = $1', [artistId]).catch(() => {});
    await db.end();
    await fs.rm(tmpCovers, { recursive: true, force: true });
    if (prevCoversDir === undefined) delete process.env.COVERS_DIR;
    else process.env.COVERS_DIR = prevCoversDir;
    if (prevLookup === undefined) delete process.env.MOTION_COVER_LOOKUP;
    else process.env.MOTION_COVER_LOOKUP = prevLookup;
  }
});

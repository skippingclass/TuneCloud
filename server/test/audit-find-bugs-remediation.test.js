import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import Fastify from 'fastify';
import { acquireAuthAttemptSlot, ipAuthAllowed, accountLoginAllowed } from '../src/security.js';
import { coverResizeBucket, sendCoverFile } from '../src/cover.js';
import { parseTtml, parseTtmlTimestamp } from '../src/lyrics/ttml.js';
import { normalizeTitleWithVersion, matchCandidate } from '../src/lyrics/trackmatch.js';
import { qrcToTtml } from '../src/lyrics/qrc.js';
import { yrcToTtml } from '../src/lyrics/yrc.js';
import { richLinesToLrc } from '../src/lyrics/limits.js';
import {
  cleanTrackTitle,
  cleanTrackArtist,
  readLocalLyrics,
  fetchLrclibLyrics,
} from '../src/lyrics.js';
import { convertSpicyLyricsBody } from '../src/spicy-lyrics.js';
import { fetchAmllLyrics } from '../src/lyrics/providers/amll.js';
import { fetchUnisonLyrics } from '../src/lyrics/providers/unison.js';
import { resolveCallbackBaseUrl } from '../src/services/lastfm.js';
import { toBigIntStr } from '../src/scanner.js';
import { searchArtist, artistCache } from '../src/spotify.js';
import { createLiveTranscodeStream, initTranscoder } from '../src/transcode.js';

test('H-4: acquireAuthAttemptSlot atomically limits concurrent Subsonic auth attempts per IP and account', () => {
  const ip = `203.0.113.${Math.floor(Math.random() * 200) + 1}`;
  const user = `toctou_user_${crypto.randomBytes(4).toString('hex')}`;
  const now = 9_000_000;

  const releases = [];
  for (let i = 0; i < 6; i++) {
    releases.push(acquireAuthAttemptSlot(user, ip, now));
  }
  assert.equal(releases.filter((r) => typeof r === 'function').length, 4, 'Only 4 concurrent attempts may be allowed per IP');
  assert.equal(releases[4], null);

  for (const r of releases) {
    if (typeof r === 'function') r();
  }

  // After releasing slots without recording failures, new attempts succeed.
  const after = acquireAuthAttemptSlot(user, ip, now);
  assert.equal(typeof after, 'function');
  after();
  assert.equal(ipAuthAllowed(ip, now), true);
  assert.equal(accountLoginAllowed(user, now), true);
});

test('H-5 / L-6 / L-7 / L-8: TTML parser stays linear on adversarial XML, caps nesting/tokens, enforces safe timestamps, collapses newlines', () => {
  const evilAttrs = `<tt xmlns="http://www.w3.org/ns/ttml"><body dur="10s"><div><p begin="0s" end="5s" ${'a="x" '.repeat(4000)}>` +
    `Hello\nWorld\r\nLine</p></div></body></tt>`;
  const t0 = performance.now();
  const parsed = parseTtml(evilAttrs, 10_000);
  const dt = performance.now() - t0;
  assert.ok(dt < 500, `TTML attribute scan should stay fast, took ${dt.toFixed(1)}ms`);
  assert.ok(parsed);
  assert.equal(parsed.synced, true);
  assert.equal(parsed.lyrics.includes('\nWorld'), false, 'Embedded newlines must be collapsed in synced LRC');
  assert.ok(parsed.lyrics.includes('Hello World Line'));

  const deepXml = `<tt><body><div><p begin="0s" end="5s">${'<span>'.repeat(200)}Deep${'</span>'.repeat(200)}</p></div></body></tt>`;
  assert.doesNotThrow(() => parseTtml(deepXml, 10_000));

  assert.equal(parseTtmlTimestamp('999999999999999999999s'), null);
  assert.equal(parseTtmlTimestamp('99999999999999999:00:00'), null);
  assert.equal(parseTtmlTimestamp('00:01:02.500'), 62500);

  const lrc = richLinesToLrc([{ startMs: 1000, text: 'Line1\n[99:99.00]Fake\r\nLine2', words: [] }]);
  assert.equal(lrc.split('\n').length, 1);
  assert.ok(lrc.includes('Line1 [99:99.00]Fake Line2'));
});

test('M-11 / L-8: metadata normalizers and QRC/YRC parsers resist ReDoS and collapse newlines', () => {
  const adversarial = 'Song ' + ' - '.repeat(5000) + ' (feat. ' + 'a '.repeat(2000) + 'Live';
  const t0 = performance.now();
  const cleanedTitle = cleanTrackTitle(adversarial);
  const cleanedArtist = cleanTrackArtist('Artist ' + 'feat. '.repeat(2000));
  const norm = normalizeTitleWithVersion('Title ' + '( '.repeat(3000) + 'Acoustic Remix');
  const qrc = qrcToTtml('[0,1000]' + 'word(0,10)'.repeat(500) + '\n' + 'x('.repeat(4000));
  const yrc = yrcToTtml('[0,1000]' + '(0,10,0)w'.repeat(500) + '\n' + '(0,'.repeat(4000));
  const dt = performance.now() - t0;

  assert.ok(dt < 400, `Metadata/QRC/YRC linear processing must finish quickly, took ${dt.toFixed(1)}ms`);
  assert.equal(typeof cleanedTitle, 'string');
  assert.equal(typeof cleanedArtist, 'string');
  assert.equal(typeof norm.normalized, 'string');
  assert.ok(qrc);
  assert.ok(yrc);

  const spicy = convertSpicyLyricsBody({
    Type: 'Line',
    Content: [
      { Type: 'Vocal', StartTime: 1.5, EndTime: 3.0, Text: 'Hello\n[00:02.00]Injected' },
    ],
  });
  assert.ok(spicy?.lyrics);
  assert.equal(spicy.lyrics.split('\n').length, 1);

  assert.equal(typeof matchCandidate({ title: 'Test', artist: 'Artist' }, 'Test', 'Artist'), 'boolean');
});

test('M-15b / M-15c: broken local TTML returns null (not raw XML), and LRCLIB filters invalid syncedLyrics & falls back to search for synced', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tunecloud-lyrics-audit-'));
  try {
    const audioPath = path.join(tmpDir, 'song.flac');
    await fs.writeFile(audioPath, 'fake');
    await fs.writeFile(path.join(tmpDir, 'song.ttml'), '<tt><body><div><p>No timestamps at all</p></div></body></tt>');
    const res = readLocalLyrics(audioPath, 'song');
    assert.equal(res, null, 'Broken TTML without valid timestamps must return null, never raw XML');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }

  const calls = [];
  const mockFetch = async (url) => {
    calls.push(String(url));
    if (String(url).includes('/api/get?')) {
      const payload = {
        id: 1,
        trackName: 'Midnight',
        artistName: 'Tester',
        duration: 180,
        syncedLyrics: 'not actually synced text without brackets',
        plainLyrics: 'Plain lyrics from get',
      };
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => payload,
        text: async () => JSON.stringify(payload),
      };
    }
    const searchPayload = [
      {
        id: 2,
        trackName: 'Midnight',
        artistName: 'Tester',
        duration: 180,
        syncedLyrics: '[00:01.00]Real synced line',
        plainLyrics: 'Real synced line',
      },
    ];
    return {
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => searchPayload,
      text: async () => JSON.stringify(searchPayload),
    };
  };

  const lrclibResult = await fetchLrclibLyrics(
    { title: 'Midnight', artist: 'Tester', album: 'Night', duration: 180 },
    { fetchImpl: mockFetch, timeoutMs: 2000 }
  );
  assert.ok(calls.some((u) => u.includes('/api/get?')));
  assert.ok(calls.some((u) => u.includes('/api/search?')), 'Must fall through to /api/search when /api/get lacks valid synced lyrics');
  assert.equal(lrclibResult?.synced, true);
  assert.equal(lrclibResult?.lyrics, '[00:01.00]Real synced line');
});

test('L-9: AMLL and Unison cap candidate fetch fanout to 5', async () => {
  let amllDetailFetches = 0;
  const amllFetch = async (url) => {
    const s = String(url);
    if (s.includes('search')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify(
          Array.from({ length: 20 }, (_, i) => ({
            id: `amll-${i}`,
            title: 'Fanout Song',
            artist: 'Fanout Artist',
            duration: 180,
            rawLyricFile: `file-${i}.ttml`,
          }))
        ),
      };
    }
    amllDetailFetches += 1;
    return { ok: false, status: 404, text: async () => '' };
  };
  await fetchAmllLyrics({ title: 'Fanout Song', artist: 'Fanout Artist', duration: 180 }, { fetchImpl: amllFetch, timeoutMs: 1000 });
  assert.ok(amllDetailFetches <= 5, `AMLL candidate fetches must be capped at 5, got ${amllDetailFetches}`);

  let unisonDetailFetches = 0;
  const unisonFetch = async (url) => {
    const s = String(url);
    if (s.includes('/search')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          tracks: Array.from({ length: 20 }, (_, i) => ({
            id: `u-${i}`,
            title: 'Fanout Song',
            artist: 'Fanout Artist',
            duration: 180,
          })),
        }),
      };
    }
    unisonDetailFetches += 1;
    return { ok: false, status: 404, text: async () => '' };
  };
  await fetchUnisonLyrics({ title: 'Fanout Song', artist: 'Fanout Artist', duration: 180 }, { fetchImpl: unisonFetch, timeoutMs: 1000 });
  assert.ok(unisonDetailFetches <= 5, `Unison candidate fetches must be capped at 5, got ${unisonDetailFetches}`);
});

test('H-7: coverResizeBucket snaps to fixed [128, 256, 512, 1024] buckets and caches resized covers on disk', async () => {
  assert.equal(coverResizeBucket(32), 128);
  assert.equal(coverResizeBucket(128), 128);
  assert.equal(coverResizeBucket(200), 256);
  assert.equal(coverResizeBucket(300), 512);
  assert.equal(coverResizeBucket(900), 1024);
  assert.equal(coverResizeBucket(2048), 1024);

  const prevCoversDir = process.env.COVERS_DIR;
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tunecloud-cover-bucket-'));
  process.env.COVERS_DIR = tmpDir;
  try {
    const coverPath = path.join(tmpDir, 'source.png');
    const imgBuf = await sharp({ create: { width: 600, height: 600, channels: 3, background: '#336699' } }).png().toBuffer();
    await fs.writeFile(coverPath, imgBuf);

    const app = Fastify({ logger: false });
    app.get('/c', async (req, reply) => sendCoverFile(req, reply, coverPath, req.query.size));

    const first = await app.inject('/c?size=180');
    assert.equal(first.statusCode, 200);
    assert.equal(first.headers['cache-control'], 'public, max-age=86400');
    const meta1 = await sharp(first.rawPayload).metadata();
    assert.equal(meta1.width, 256);

    const resizedEntries = await fs.readdir(path.join(tmpDir, 'resized'));
    assert.equal(resizedEntries.filter((n) => n.endsWith('.jpg')).length, 1);

    const second = await app.inject('/c?size=256');
    assert.equal(second.statusCode, 200);
    const meta2 = await sharp(second.rawPayload).metadata();
    assert.equal(meta2.width, 256);
    await app.close();
  } finally {
    process.env.COVERS_DIR = prevCoversDir;
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('M-6 / M-8 / M-21: Last.fm Host/Origin fallback blocked, lossless 64-bit dev/ino mapping, and Spotify/Deezer CDN URL enforcement', async () => {
  const prevPublic = process.env.PUBLIC_URL;
  delete process.env.PUBLIC_URL;
  try {
    const req = {
      headers: {
        host: 'invalid host!!',
        origin: 'https://evil.attacker.example',
      },
      protocol: 'https',
    };
    assert.equal(resolveCallbackBaseUrl(req), null);
  } finally {
    if (prevPublic !== undefined) process.env.PUBLIC_URL = prevPublic;
  }

  assert.equal(toBigIntStr((1n << 63n)), '-9223372036854775808');
  assert.equal(toBigIntStr((1n << 64n) - 1n), '-1');
  assert.notEqual(toBigIntStr((1n << 63n) + 1n), toBigIntStr((1n << 63n) + 2n));

  artistCache.clear();
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes('api.deezer.com')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: [{
            id: 1,
            name: 'UnsafeImageBand',
            nb_fan: 5000,
            picture_xl: 'https://evil.internal.local/ssrf.jpg',
          }],
        }),
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  try {
    const info = await searchArtist('UnsafeImageBand');
    assert.equal(info?.image ?? null, null, 'Non-CDN artist image URL must be dropped');
  } finally {
    globalThis.fetch = prevFetch;
    artistCache.clear();
  }
});

test('H-1: createLiveTranscodeStream aborts cleanly when signal is already aborted without leaking a slot', async () => {
  await initTranscoder({ info() {}, warn() {}, error() {} });
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    () => createLiveTranscodeStream(
      new URL('./fixtures/tags/sample.flac', import.meta.url).pathname,
      { format: 'opus', bitrate: 128, timeOffset: 0 },
      { signal: ac.signal }
    ),
    (err) => err?.name === 'AbortError' || err?.code === 'ABORT_ERR' || /abort/i.test(err?.message || '')
  );
});

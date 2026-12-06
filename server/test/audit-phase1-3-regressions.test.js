import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import { sendAudioFile, sendTrackAudio } from '../src/streaming.js';
import { initTranscoder, shutdownTranscoder } from '../src/transcode.js';
import { extractVideoUrlsFromHtml, parseMasterPlaylist } from '../src/motion-cover.js';
import { isSafeArtistImageUrl } from '../src/spotify.js';
import { matchTitles, normalizeTitleWithVersion } from '../src/lyrics/trackmatch.js';
import { parseTtml } from '../src/lyrics/ttml.js';
import { parseQrc } from '../src/lyrics/qrc.js';
import { escapeXml } from '../src/subsonic/response.js';
import { encryptSubsonicSecret, decryptSubsonicSecret, needsSubsonicSecretRefresh } from '../src/auth.js';
import { resolveCallbackBaseUrl } from '../src/services/lastfm.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.join(__dirname, 'fixtures', 'tags');
const SAMPLE_FLAC = path.join(FIXTURES_DIR, 'sample.flac');

const tempCacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunecloud-phase1-3-test-'));
const origEnv = {
  MUSIC_DIR: process.env.MUSIC_DIR,
  TRANSCODE_ENABLED: process.env.TRANSCODE_ENABLED,
  TRANSCODE_CACHE_DIR: process.env.TRANSCODE_CACHE_DIR,
  SUBSONIC_ENCRYPTION_KEY: process.env.SUBSONIC_ENCRYPTION_KEY,
  PUBLIC_URL: process.env.PUBLIC_URL,
  CORS_ORIGIN: process.env.CORS_ORIGIN,
};

process.env.MUSIC_DIR = FIXTURES_DIR;
process.env.TRANSCODE_ENABLED = 'true';
process.env.TRANSCODE_CACHE_DIR = tempCacheDir;

const caps = await initTranscoder({ info() {}, warn() {}, error() {} });

after(async () => {
  await shutdownTranscoder();
  fs.rmSync(tempCacheDir, { recursive: true, force: true });
  for (const [k, v] of Object.entries(origEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

test('POST /rest/stream live transcode does not abort prematurely when request body ends', async () => {
  if (!caps.enabled) return;
  const app = Fastify();
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, body, done) => {
    done(null, Object.fromEntries(new URLSearchParams(body)));
  });
  const track = { file_path: SAMPLE_FLAC, format: 'flac', bitrate: 950000, duration: 2, mtime: new Date() };
  app.post('/rest/stream', async (req, reply) => {
    return sendTrackAudio(req, reply, track, { format: 'mp3', maxBitRate: 128 }, { isSubsonic: true });
  });
  try {
    const res = await app.inject({
      method: 'POST',
      url: '/rest/stream',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'id=1&format=mp3&maxBitRate=128',
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['x-tunecloud-transcoded'], '1');
    assert.ok(res.rawPayload.length > 256, `expected transcoded audio bytes, got ${res.rawPayload.length}`);
  } finally {
    await app.close();
  }
});

test('reply.hijack() in streaming.js preserves CORS headers on audio responses', async () => {
  const app = Fastify();
  await app.register(cors, { origin: ['https://player.example.com'], credentials: false });
  app.get('/stream', (req, reply) => sendAudioFile(req, reply, SAMPLE_FLAC, 'flac'));
  try {
    const res = await app.inject({
      method: 'GET',
      url: '/stream',
      headers: { origin: 'https://player.example.com' },
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['access-control-allow-origin'], 'https://player.example.com');
  } finally {
    await app.close();
  }
});

test('motion-cover extractVideoUrlsFromHtml does not bleed across JSON objects and parseMasterPlaylist handles malformed tags', () => {
  const html = `
    <script>{"motionSquareVideo1x1":{"id":"empty"},"motionDetailTall":{"video":"https://mvod.itunes.apple.com/v4/tl/tall.m3u8"}}</script>
  `;
  const { squareM3u8, tallM3u8 } = extractVideoUrlsFromHtml(html);
  assert.equal(squareM3u8, null);
  assert.equal(tallM3u8, 'https://mvod.itunes.apple.com/v4/tl/tall.m3u8');

  const brokenMaster = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=999999,CODECS="hvc1.1",RESOLUTION=2160x2160',
    '#EXT-X-STREAM-INF:BANDWIDTH=1500000,CODECS="avc1.64001f",RESOLUTION=960x960',
    'https://mvod.itunes.apple.com/v4/ok/960.m3u8',
  ].join('\n');
  const variants = parseMasterPlaylist(brokenMaster, 'https://mvod.itunes.apple.com/v4/master.m3u8');
  assert.equal(variants.length, 1);
  assert.equal(variants[0].width, 960);
  assert.match(variants[0].codecs, /avc1/);
});

test('spotify isSafeArtistImageUrl allows Spotify/Deezer CDNs and blocks arbitrary hosts', () => {
  assert.equal(isSafeArtistImageUrl('https://i.scdn.co/image/abc'), true);
  assert.equal(isSafeArtistImageUrl('https://e-cdns-images.dzcdn.net/images/artist/123/500x500.jpg'), true);
  assert.equal(isSafeArtistImageUrl('http://i.scdn.co/image/abc'), false);
  assert.equal(isSafeArtistImageUrl('https://169.254.169.254/latest/meta-data/'), false);
  assert.equal(isSafeArtistImageUrl('https://evil.example.com/i.scdn.co/a.jpg'), false);
});

test('trackmatch preserves normal titles containing "live" while still catching live versions', () => {
  const longLive = normalizeTitleWithVersion('Long Live');
  assert.equal(longLive.normalized, 'long live');
  assert.equal(longLive.version.isLive, false);

  const liveForever = normalizeTitleWithVersion('I Want To Live Forever');
  assert.equal(liveForever.normalized, 'i want to live forever');
  assert.equal(liveForever.version.isLive, false);

  assert.equal(matchTitles('Long Live', 'Long Live'), true);
  assert.equal(matchTitles('Song (Live)', 'Song'), false);
  assert.equal(matchTitles('Song Live at Wembley', 'Song'), false);
});

test('TTML parser skips nested translations in timed spans, keeps standalone bg, and handles v2-first duets', () => {
  const xml = `
    <tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata">
      <body><div>
        <p begin="1s" end="3s" ttm:agent="v2"><span begin="1s" end="2s">Hello<span ttm:role="x-translation">Привет</span></span></p>
        <p begin="4s" end="6s" ttm:agent="v1"><span begin="4s" end="5s">World</span></p>
        <p begin="7s" end="9s" ttm:role="x-bg"><span begin="7s" end="8s">(ooh)</span></p>
      </div></body>
    </tt>`;
  const res = parseTtml(xml, 60000);
  assert.ok(res);
  assert.equal(res.richLines[0].text, 'Hello');
  assert.equal(res.richLines[0].opposite, true);
  assert.equal(res.richLines[1].opposite, undefined);
  assert.equal(res.richLines[2].isBackground, true);
});

test('QRC parser decodes numeric XML entities including newlines and apostrophes', () => {
  const xml = '<?xml version="1.0"?><QrcInfos><Lyric_1 LyricContent="[1000,2000]Don&#39;t(1000,1000) stop(2000,1000)&#10;[4000,2000]Now(4000,1500)"/></QrcInfos>';
  const res = parseQrc(xml, 60000);
  assert.ok(res);
  assert.equal(res.richLines.length, 2);
  assert.equal(res.richLines[0].text, "Don't stop");
  assert.equal(res.richLines[1].text, 'Now');
});

test('Subsonic escapeXml strips illegal XML 1.0 control characters', () => {
  assert.equal(escapeXml('Hi\u0000\u0007\u001B <World>\n\t'), 'Hi &lt;World&gt;\n\t');
});

test('auth needsSubsonicSecretRefresh avoids redundant rewrites and rejects truncated GCM tags', () => {
  process.env.SUBSONIC_ENCRYPTION_KEY = 'a'.repeat(48);
  const enc = encryptSubsonicSecret('super-secret-pass');
  assert.equal(needsSubsonicSecretRefresh(enc, 'super-secret-pass'), false);
  assert.equal(needsSubsonicSecretRefresh(enc, 'other-pass'), true);

  const [iv, tag, data] = enc.split(':');
  const shortTag = `${iv}:${tag.slice(0, 8)}:${data}`;
  assert.equal(decryptSubsonicSecret(shortTag), null);
});

test('Last.fm resolveCallbackBaseUrl rejects spoofed cross-host Origin when Host is present', () => {
  delete process.env.PUBLIC_URL;
  delete process.env.CORS_ORIGIN;
  const spoofed = resolveCallbackBaseUrl({
    headers: { origin: 'https://attacker.evil', host: 'music.example.com' },
    protocol: 'https',
  });
  assert.equal(spoofed, 'https://music.example.com');
});

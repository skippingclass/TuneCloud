import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import Fastify from 'fastify';
import {
  TRANSCODE_PROFILES,
  initTranscoder,
  shutdownTranscoder,
  getTranscodeCapabilities,
  normalizeTargetBitrate,
  resolveTranscodePlan,
  buildFfmpegArgs,
  buildCacheKey,
  cachePathFor,
  lookupTranscodeCache,
  openTranscodeCache,
  createLiveTranscodeStream,
  getTranscodeCacheStats,
  clearTranscodeCache,
  getActiveTranscodeProcessCount,
} from '../src/transcode.js';
import { sendTrackAudio, serveValidatedFile } from '../src/streaming.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.join(__dirname, 'fixtures', 'tags');
const SAMPLE_FLAC = path.join(FIXTURES_DIR, 'sample.flac');
const SAMPLE_WMA = path.join(FIXTURES_DIR, 'sample.wma');
const SAMPLE_OPUS_30S = path.join(FIXTURES_DIR, 'duration-30s.opus');

const tempCacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tunecloud-transcode-test-'));
const origEnv = {
  MUSIC_DIR: process.env.MUSIC_DIR,
  TRANSCODE_ENABLED: process.env.TRANSCODE_ENABLED,
  TRANSCODE_CACHE_DIR: process.env.TRANSCODE_CACHE_DIR,
  TRANSCODE_CACHE_MB: process.env.TRANSCODE_CACHE_MB,
  TRANSCODE_MAX_CONCURRENCY: process.env.TRANSCODE_MAX_CONCURRENCY,
};

process.env.MUSIC_DIR = FIXTURES_DIR;
process.env.TRANSCODE_ENABLED = 'true';
process.env.TRANSCODE_CACHE_DIR = tempCacheDir;
process.env.TRANSCODE_CACHE_MB = '64';
process.env.TRANSCODE_MAX_CONCURRENCY = '2';

const caps = await initTranscoder({ info() {}, warn() {}, error() {} });

after(async () => {
  await shutdownTranscoder();
  fs.rmSync(tempCacheDir, { recursive: true, force: true });
  for (const [k, v] of Object.entries(origEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

function collectStream(stream) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    stream.on('data', (c) => chunks.push(c));
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });
}

test('resolveTranscodePlan leaves Original / raw requests untouched and smart-bypasses efficient lossy files', () => {
  if (!caps.enabled) return;

  const flacTrack = { file_path: SAMPLE_FLAC, format: 'flac', bitrate: 950000, duration: 180 };
  const mp3_128 = { file_path: path.join(FIXTURES_DIR, 'sample.mp3'), format: 'mp3', bitrate: 128000, duration: 180 };
  const mp3_320 = { file_path: path.join(FIXTURES_DIR, 'sample.mp3'), format: 'mp3', bitrate: 320000, duration: 180 };
  const opus_128 = { file_path: SAMPLE_OPUS_30S, format: 'opus', bitrate: 128000, duration: 30 };
  const wmaTrack = { file_path: SAMPLE_WMA, format: 'wma', bitrate: 128000, duration: 30 };

  assert.equal(resolveTranscodePlan(flacTrack, {}).transcode, false);
  assert.equal(resolveTranscodePlan(flacTrack, { format: 'raw', maxBitRate: 128 }).transcode, false);

  const flacPlan = resolveTranscodePlan(flacTrack, { format: 'opus', bitrate: 128 });
  assert.equal(flacPlan.transcode, true);
  assert.equal(flacPlan.profile.format, 'opus');
  assert.equal(flacPlan.bitrate, 128);

  // 128k MP3 when client requests 160k auto -> smart bypass
  const bypassPlan = resolveTranscodePlan(mp3_128, { format: 'auto', bitrate: 160 });
  assert.equal(bypassPlan.transcode, false);
  assert.equal(bypassPlan.reason, 'smart_bypass');

  // 320k MP3 when client requests 128k -> transcode down
  const downPlan = resolveTranscodePlan(mp3_320, { format: 'opus', bitrate: 128 });
  assert.equal(downPlan.transcode, true);
  assert.equal(downPlan.bitrate, 128);

  // Lossy format conversion must not upscale (128k opus -> mp3 with 320 requested -> clamped to 128k)
  const noUpscale = resolveTranscodePlan(opus_128, { format: 'mp3', bitrate: 320 });
  assert.equal(noUpscale.transcode, true);
  assert.equal(noUpscale.profile.format, 'mp3');
  assert.equal(noUpscale.bitrate, 128);

  // WMA always transcodes when requested
  const wmaPlan = resolveTranscodePlan(wmaTrack, { format: 'opus', bitrate: 192 });
  assert.equal(wmaPlan.transcode, true);

  // Subsonic request with only maxBitRate defaults to mp3
  const subsonicPlan = resolveTranscodePlan(flacTrack, { maxBitRate: 192 }, { isSubsonic: true });
  assert.equal(subsonicPlan.transcode, true);
  assert.equal(subsonicPlan.profile.format, 'mp3');
  assert.equal(subsonicPlan.bitrate, 192);

  // Invalid / injected format safely rejected
  assert.equal(resolveTranscodePlan(flacTrack, { format: 'opus; rm -rf /' }).transcode, false);
});

test('buildFfmpegArgs places -ss before -i for timeOffset and strips video streams', () => {
  if (!caps.enabled) return;
  const plan = resolveTranscodePlan(
    { file_path: SAMPLE_FLAC, format: 'flac', bitrate: 950000, duration: 180 },
    { format: 'opus', bitrate: 128, timeOffset: 15.5 },
  );
  const args = buildFfmpegArgs(SAMPLE_FLAC, plan);
  const ssIdx = args.indexOf('-ss');
  const iIdx = args.indexOf('-i');
  assert.ok(ssIdx >= 0 && iIdx > ssIdx, 'expected -ss before -i');
  assert.equal(args[ssIdx + 1], '15.500');
  assert.ok(args.includes('-vn'));
  assert.equal(args[args.length - 1], 'pipe:1');
});

test('FFmpeg transcodes FLAC to opus/aac/mp3 and WMA to opus with valid headers', async (t) => {
  if (!caps.enabled) {
    t.skip('ffmpeg binary unavailable');
    return;
  }

  for (const [format, checkMagic] of [
    ['opus', (buf) => buf.subarray(0, 4).toString('ascii') === 'OggS'],
    ['aac', (buf) => buf[0] === 0xff && (buf[1] & 0xf0) === 0xf0],
    ['mp3', (buf) => buf.subarray(0, 3).toString('ascii') === 'ID3' || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)],
  ]) {
    const plan = resolveTranscodePlan(
      { file_path: SAMPLE_FLAC, format: 'flac', bitrate: 950000, duration: 5 },
      { format, bitrate: 128 },
    );
    const { stream } = await createLiveTranscodeStream(SAMPLE_FLAC, plan);
    const buf = await collectStream(stream);
    assert.ok(buf.length > 64, `expected non-empty ${format} output`);
    assert.ok(checkMagic(buf), `expected valid ${format} header magic`);
  }

  // WMA -> Opus
  const wmaPlan = resolveTranscodePlan(
    { file_path: SAMPLE_WMA, format: 'wma', bitrate: 128000, duration: 5 },
    { format: 'opus', bitrate: 128 },
  );
  const { stream: wmaStream } = await createLiveTranscodeStream(SAMPLE_WMA, wmaPlan);
  const wmaBuf = await collectStream(wmaStream);
  assert.equal(wmaBuf.subarray(0, 4).toString('ascii'), 'OggS');
});

test('Hybrid HTTP transcode streams live on miss, caches to /tmp, and serves 206 Range on hit & Safari probe', async (t) => {
  if (!caps.enabled) {
    t.skip('ffmpeg binary unavailable');
    return;
  }
  await clearTranscodeCache();

  const app = Fastify();
  const track = {
    id: 1,
    file_path: SAMPLE_FLAC,
    format: 'flac',
    bitrate: 950000,
    duration: 5,
    audio_hash: 'test-hash-flac-1',
  };
  app.get('/stream', async (req, reply) => sendTrackAudio(req, reply, track, req.query || {}));
  await app.ready();

  try {
    // 1. Original request -> bit-perfect FLAC, no transcode header
    const rawRes = await app.inject({ method: 'GET', url: '/stream' });
    assert.equal(rawRes.statusCode, 200);
    assert.equal(rawRes.headers['content-type'], 'audio/flac');
    assert.equal(rawRes.headers['x-tunecloud-transcoded'], undefined);

    // 2. First transcoded request -> live stream + caches on EOF
    const missRes = await app.inject({ method: 'GET', url: '/stream?format=opus&bitrate=128' });
    assert.equal(missRes.statusCode, 200);
    assert.equal(missRes.headers['content-type'], 'audio/ogg');
    assert.equal(missRes.headers['x-tunecloud-transcoded'], '1');
    assert.equal(missRes.headers['x-tunecloud-format'], 'opus');
    assert.equal(missRes.headers['x-tunecloud-bitrate'], '128');
    assert.equal(missRes.headers['x-tunecloud-cache'], 'miss');
    assert.equal(missRes.rawPayload.subarray(0, 4).toString('ascii'), 'OggS');

    // Wait briefly for atomic rename to complete after stream close
    const stat = fs.statSync(SAMPLE_FLAC);
    const plan = resolveTranscodePlan(track, { format: 'opus', bitrate: 128 });
    const key = buildCacheKey(track, SAMPLE_FLAC, stat, plan);
    let cachedPath = null;
    for (let i = 0; i < 30; i++) {
      cachedPath = await lookupTranscodeCache(key, plan.profile);
      if (cachedPath) break;
      await new Promise((r) => setTimeout(r, 30));
    }
    assert.ok(cachedPath, 'expected transcoded file to be committed to ephemeral cache');

    // 3. Second request with Range header -> HTTP 206 Partial Content from cache!
    const hitRes = await app.inject({
      method: 'GET',
      url: '/stream?format=opus&bitrate=128',
      headers: { range: 'bytes=0-63' },
    });
    assert.equal(hitRes.statusCode, 206);
    assert.equal(hitRes.headers['x-tunecloud-cache'], 'hit');
    assert.match(hitRes.headers['content-range'], /^bytes 0-63\/\d+$/);
    assert.equal(hitRes.rawPayload.length, 64);

    // 4. Safari bytes=0-1 probe on uncached profile (mp3 128k) -> waits and returns 206!
    const safariRes = await app.inject({
      method: 'GET',
      url: '/stream?format=mp3&bitrate=128',
      headers: { range: 'bytes=0-1' },
    });
    assert.equal(safariRes.statusCode, 206);
    assert.equal(safariRes.headers['x-tunecloud-cache'], 'hit');
    assert.equal(safariRes.rawPayload.length, 2);

    // 5. Cache stats & clear
    const beforeClear = await getTranscodeCacheStats();
    assert.ok(beforeClear.enabled);
    assert.ok(beforeClear.files >= 2);
    assert.ok(beforeClear.bytes > 0);

    const cleared = await clearTranscodeCache();
    assert.ok(cleared.clearedFiles >= 2);
    const afterClear = await getTranscodeCacheStats();
    assert.equal(afterClear.files, 0);
    assert.equal(afterClear.bytes, 0);
  } finally {
    await app.close();
  }
});

test('timeOffset seeking produces a shorter stream and aborting kills FFmpeg cleanly', async (t) => {
  if (!caps.enabled) {
    t.skip('ffmpeg binary unavailable');
    return;
  }

  const track = { file_path: SAMPLE_OPUS_30S, format: 'opus', bitrate: 128000, duration: 30 };
  const fullPlan = resolveTranscodePlan(track, { format: 'mp3', bitrate: 96, timeOffset: 0 });
  const seekPlan = resolveTranscodePlan(track, { format: 'mp3', bitrate: 96, timeOffset: 20 });

  const { stream: fullStream } = await createLiveTranscodeStream(SAMPLE_OPUS_30S, fullPlan);
  const fullBuf = await collectStream(fullStream);

  const { stream: seekStream } = await createLiveTranscodeStream(SAMPLE_OPUS_30S, seekPlan);
  const seekBuf = await collectStream(seekStream);

  assert.ok(seekBuf.length > 0 && seekBuf.length < fullBuf.length * 0.6, 'expected -ss 20 output to be substantially smaller than full 30s stream');

  // Abort test: verify no leaked child processes
  const controller = new AbortController();
  const { stream: abortStream } = await createLiveTranscodeStream(SAMPLE_OPUS_30S, fullPlan, { signal: controller.signal });
  abortStream.on('error', () => {});
  controller.abort();

  for (let i = 0; i < 30; i++) {
    if (getActiveTranscodeProcessCount() === 0) break;
    await new Promise((r) => setTimeout(r, 30));
  }
  assert.equal(getActiveTranscodeProcessCount(), 0);
  assert.equal(getTranscodeCapabilities().enabled, true);
});

test('BUG-09: non-finite/invalid bitrate falls back to profile default and never emits -b:a 0k', async (t) => {
  if (!caps.enabled) {
    t.skip('ffmpeg binary unavailable');
    return;
  }

  const flacTrack = { file_path: SAMPLE_FLAC, format: 'flac', bitrate: 320000, duration: 5 };
  for (const badBitrate of ['Infinity', Infinity, '1e999', 'NaN', '-1', '', undefined]) {
    const plan = resolveTranscodePlan(flacTrack, { format: 'opus', bitrate: badBitrate }, { isSubsonic: false });
    assert.equal(plan.transcode, true, `expected transcode=true for bitrate=${String(badBitrate)}`);
    assert.equal(plan.bitrate, TRANSCODE_PROFILES.opus.defaultBitrate, `expected defaultBitrate for bitrate=${String(badBitrate)}`);
    const args = buildFfmpegArgs(SAMPLE_FLAC, plan);
    assert.equal(args.includes('0k'), false, `FFmpeg args must never include 0k for bitrate=${String(badBitrate)}`);
  }

  // Direct normalizeTargetBitrate checks
  assert.equal(normalizeTargetBitrate('Infinity', TRANSCODE_PROFILES.opus), TRANSCODE_PROFILES.opus.defaultBitrate);
  assert.equal(normalizeTargetBitrate('1e999', TRANSCODE_PROFILES.mp3), TRANSCODE_PROFILES.mp3.defaultBitrate);
  assert.equal(normalizeTargetBitrate('-5', TRANSCODE_PROFILES.aac), TRANSCODE_PROFILES.aac.defaultBitrate);
  assert.equal(normalizeTargetBitrate('Infinity', null), 0);

  // Without format, invalid bitrate does not trigger a broken transcode
  const noFormatPlan = resolveTranscodePlan(flacTrack, { bitrate: 'Infinity' }, { isSubsonic: false });
  assert.equal(noFormatPlan.transcode, false);

  // HTTP /stream with bitrate=Infinity produces a valid 200 opus stream at default bitrate
  const app = Fastify();
  app.get('/stream', async (req, reply) => sendTrackAudio(req, reply, flacTrack, req.query || {}));
  await app.ready();
  try {
    const res = await app.inject({ method: 'GET', url: '/stream?format=opus&bitrate=Infinity' });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['x-tunecloud-bitrate'], String(TRANSCODE_PROFILES.opus.defaultBitrate));
    assert.equal(res.rawPayload.subarray(0, 4).toString('ascii'), 'OggS');
  } finally {
    await app.close();
  }
});

test('BUG-10: openTranscodeCache serves full bytes after disk unlink and closes handles on HEAD/416 without fd leaks', async (t) => {
  if (!caps.enabled) {
    t.skip('ffmpeg binary unavailable');
    return;
  }

  const profile = TRANSCODE_PROFILES.opus;
  const payload = Buffer.from('OggS-cached-transcode-payload-0123456789abcdef'.repeat(64));

  // 1. Direct handle read survives concurrent unlink
  const key1 = 'bug10-unlink-direct';
  const file1 = cachePathFor(key1, profile);
  await fs.promises.writeFile(file1, payload);

  const opened1 = await openTranscodeCache(key1, profile);
  assert.ok(opened1);
  assert.equal(opened1.stat.size, payload.length);
  await fs.promises.unlink(file1);

  const readBack = await collectStream(opened1.handle.createReadStream({ autoClose: true }));
  assert.deepEqual(readBack, payload);
  // Wait briefly for autoClose fd release
  for (let i = 0; i < 20 && opened1.handle.fd !== -1; i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(opened1.handle.fd, -1, 'FileHandle must be closed after stream finishes');

  // 2. serveValidatedFile with pre-opened handle streams full body and 206 Range after unlink, and closes on HEAD & 416
  const handles = [];
  const app = Fastify();
  app.route({
    method: ['GET', 'HEAD'],
    url: '/cached/:key',
    handler: async (req, reply) => {
      const opened = await openTranscodeCache(req.params.key, profile);
      assert.ok(opened);
      handles.push(opened.handle);
      // Unlink immediately after open to simulate concurrent cache eviction / clearTranscodeCache()
      await fs.promises.unlink(opened.path);
      return serveValidatedFile(
        req,
        reply,
        opened.path,
        opened.stat.size,
        profile.format,
        { 'X-TuneCloud-Cache': 'hit' },
        { fileHandle: opened.handle }
      );
    },
  });
  await app.ready();

  try {
    // Full GET after unlink
    const keyGet = 'bug10-http-get';
    await fs.promises.writeFile(cachePathFor(keyGet, profile), payload);
    const getRes = await app.inject({ method: 'GET', url: `/cached/${keyGet}` });
    assert.equal(getRes.statusCode, 200);
    assert.deepEqual(getRes.rawPayload, payload);

    // Partial Range 206 after unlink
    const keyRange = 'bug10-http-range';
    await fs.promises.writeFile(cachePathFor(keyRange, profile), payload);
    const rangeRes = await app.inject({
      method: 'GET',
      url: `/cached/${keyRange}`,
      headers: { range: 'bytes=10-49' },
    });
    assert.equal(rangeRes.statusCode, 206);
    assert.deepEqual(rangeRes.rawPayload, payload.subarray(10, 50));

    // HEAD closes handle without streaming
    const keyHead = 'bug10-http-head';
    await fs.promises.writeFile(cachePathFor(keyHead, profile), payload);
    const headRes = await app.inject({ method: 'HEAD', url: `/cached/${keyHead}` });
    assert.equal(headRes.statusCode, 200);
    assert.equal(headRes.headers['content-length'], String(payload.length));

    // Invalid Range (416) closes handle without streaming
    const key416 = 'bug10-http-416';
    await fs.promises.writeFile(cachePathFor(key416, profile), payload);
    const errRangeRes = await app.inject({
      method: 'GET',
      url: `/cached/${key416}`,
      headers: { range: `bytes=${payload.length + 100}-` },
    });
    assert.equal(errRangeRes.statusCode, 416);

    // All handles must be closed (fd === -1)
    for (let i = 0; i < 30 && handles.some((h) => h.fd !== -1); i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    for (const h of handles) {
      assert.equal(h.fd, -1, 'Every opened FileHandle must be closed on GET/Range/HEAD/416');
    }
  } finally {
    await app.close();
  }
});

test('backpressured live transcode drains after fast ffmpeg exit and never leaks concurrency slots', { skip: !caps.enabled }, async () => {
  const plan = {
    transcode: true,
    profile: TRANSCODE_PROFILES.opus,
    bitrate: 192,
    timeOffset: 0,
    estimateContentLength: false,
  };

  // Run 4 sequential slow-consumer live transcodes (> TRANSCODE_MAX_CONCURRENCY = 2).
  // Previously, pausing output while ffmpeg finished and exited left child.stdout paused forever,
  // stalling playback mid-track and permanently leaking activeJobs slots.
  for (let i = 0; i < 4; i++) {
    const { stream } = await createLiveTranscodeStream(SAMPLE_OPUS_30S, plan, { cacheKey: null });
    // Let ffmpeg fill the 16KB PassThrough buffer and exit before we start reading slowly.
    await new Promise((r) => setTimeout(r, 250));
    const chunks = [];
    for await (const chunk of stream) {
      chunks.push(chunk);
    }
    const buf = Buffer.concat(chunks);
    assert.ok(buf.length > 16 * 1024, `Slow-consumer stream #${i + 1} should drain full audio (${buf.length} bytes)`);
  }

  // Also verify aborting backpressured streams releases slots so subsequent streams never deadlock.
  for (let i = 0; i < 4; i++) {
    const controller = new AbortController();
    const { stream } = await createLiveTranscodeStream(SAMPLE_OPUS_30S, plan, {
      cacheKey: null,
      signal: controller.signal,
    });
    stream.on('error', () => {});
    await new Promise((r) => setTimeout(r, 150));
    controller.abort();
  }

  // A final stream must acquire a slot immediately and complete cleanly.
  const finalLive = await createLiveTranscodeStream(SAMPLE_OPUS_30S, plan, { cacheKey: null });
  const finalBuf = await collectStream(finalLive.stream);
  assert.ok(finalBuf.length > 1000, 'Stream after aborted backpressured jobs must succeed without deadlock');
  assert.equal(getActiveTranscodeProcessCount(), 0);
});

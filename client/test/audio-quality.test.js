import test from 'node:test';
import assert from 'node:assert/strict';
import './setup.js';
import {
  DEFAULT_AUDIO_QUALITY,
  normalizeAudioQuality,
  readAudioQuality,
  saveAudioQuality,
  detectBrowserAudioFormat,
  resolveTrackStreamProfile,
  formatBytesCompact,
} from '../src/utils/audioQuality.js';
import { api } from '../src/api.js';

test('audioQuality persists per-device mode/codec/bitrate in localStorage and defaults to Original', () => {
  localStorage.clear();
  assert.deepEqual(readAudioQuality(), DEFAULT_AUDIO_QUALITY);

  const saved = saveAudioQuality({ mode: 'transcode', bitrate: 128, format: 'opus' });
  assert.equal(saved.mode, 'transcode');
  assert.equal(saved.bitrate, 128);
  assert.equal(saved.format, 'opus');
  assert.deepEqual(readAudioQuality(), saved);

  // Switching to opus clamps 320k -> 256k; switching to mp3 clamps 64k -> 96k
  assert.equal(normalizeAudioQuality({ mode: 'transcode', bitrate: 320, format: 'opus' }).bitrate, 256);
  assert.equal(normalizeAudioQuality({ mode: 'transcode', bitrate: 64, format: 'mp3' }).bitrate, 96);

  // Legacy preset modes migrate cleanly to transcode
  const migrated = normalizeAudioQuality({ mode: 'saver', format: 'auto' });
  assert.equal(migrated.mode, 'transcode');
  assert.equal(migrated.bitrate, 96);

  // Invalid inputs fall back safely
  const bad = normalizeAudioQuality({ mode: 'hacked', bitrate: 9999, format: 'evil' });
  assert.equal(bad.mode, 'original');
  assert.equal(bad.format, 'auto');
});

test('detectBrowserAudioFormat picks Opus on Chrome/Firefox, AAC on Safari, and MP3 as fallback', () => {
  const chromeLike = { canPlayType: (m) => (m.includes('opus') ? 'probably' : '') };
  const safariLike = { canPlayType: (m) => (m.includes('mp4a') || m.includes('aac') ? 'probably' : '') };
  const bareLike = { canPlayType: () => '' };

  assert.equal(detectBrowserAudioFormat(['opus', 'aac', 'mp3'], chromeLike), 'opus');
  assert.equal(detectBrowserAudioFormat(['opus', 'aac', 'mp3'], safariLike), 'aac');
  assert.equal(detectBrowserAudioFormat(['opus', 'aac', 'mp3'], bareLike), 'mp3');
});

test('resolveTrackStreamProfile keeps Original untouched, auto-transcodes WMA, and smart-bypasses efficient lossy tracks', () => {
  const caps = { enabled: true, formats: ['opus', 'aac', 'mp3'] };
  const chromeLike = { canPlayType: (m) => (m.includes('opus') ? 'probably' : '') };

  const flac = { id: 1, format: 'flac', bitrate: 950000 };
  const mp3_128 = { id: 2, format: 'mp3', bitrate: 128000 };
  const mp3_320 = { id: 3, format: 'mp3', bitrate: 320000 };
  const wma = { id: 4, format: 'wma', bitrate: 128000 };

  // Original mode: FLAC & MP3 stay direct bit-perfect
  assert.equal(resolveTrackStreamProfile(flac, { mode: 'original' }, caps, chromeLike).transcoded, false);
  assert.equal(resolveTrackStreamProfile(mp3_320, { mode: 'original' }, caps, chromeLike).transcoded, false);

  // Original mode: WMA auto-transcodes so browser can play it
  const wmaProfile = resolveTrackStreamProfile(wma, { mode: 'original' }, caps, chromeLike);
  assert.equal(wmaProfile.transcoded, true);
  assert.equal(wmaProfile.autoFallback, true);
  assert.equal(wmaProfile.format, 'opus');

  // Transcode (160k): FLAC transcodes to opus 160k
  const flacTrans = resolveTrackStreamProfile(flac, { mode: 'transcode', bitrate: 160, format: 'auto' }, caps, chromeLike);
  assert.equal(flacTrans.transcoded, true);
  assert.deepEqual(flacTrans.params, { format: 'opus', bitrate: 160 });

  // Transcode (160k): 128k MP3 smart-bypasses (no pointless re-encode)
  const mp3Bypass = resolveTrackStreamProfile(mp3_128, { mode: 'transcode', bitrate: 160, format: 'auto' }, caps, chromeLike);
  assert.equal(mp3Bypass.transcoded, false);
  assert.equal(mp3Bypass.bypassed, true);
  assert.equal(mp3Bypass.params, null);

  // Disabled server capabilities -> never requests transcoding
  assert.equal(resolveTrackStreamProfile(flac, { mode: 'transcode', bitrate: 96 }, { enabled: false }, chromeLike).transcoded, false);
});

test('api.streamUrl preserves clean URL by default and appends transcode query params when provided', () => {
  assert.equal(api.streamUrl(42), '/api/stream/42');
  assert.equal(api.streamUrl(42, null), '/api/stream/42');
  assert.equal(
    api.streamUrl(42, { format: 'opus', bitrate: 128 }),
    '/api/stream/42?format=opus&bitrate=128',
  );
  assert.equal(
    api.streamUrl(42, { format: 'aac', bitrate: 192, t: 35.5 }),
    '/api/stream/42?format=aac&bitrate=192&t=35.50',
  );
  assert.equal(formatBytesCompact(512), '512 B');
  assert.equal(formatBytesCompact(2048), '2.0 KB');
  assert.equal(formatBytesCompact(5 * 1024 * 1024), '5.0 MB');
});

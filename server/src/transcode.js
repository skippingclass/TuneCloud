import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import { PassThrough } from 'node:stream';
import { isWithinRoot } from './paths.js';
import {
  transcodeOpened,
  transcodeClosed,
  recordTranscodeRequest,
  setTranscodeCacheBytes,
} from './metrics.js';

export const TRANSCODE_PROFILES = Object.freeze({
  opus: Object.freeze({
    format: 'opus',
    codec: 'libopus',
    container: 'ogg',
    ext: 'ogg',
    contentType: 'audio/ogg',
    bitrates: Object.freeze([64, 96, 128, 160, 192, 256]),
    defaultBitrate: 128,
    minBitrate: 64,
    maxBitrate: 256,
  }),
  aac: Object.freeze({
    format: 'aac',
    codec: 'aac',
    container: 'adts',
    ext: 'aac',
    contentType: 'audio/aac',
    bitrates: Object.freeze([96, 128, 160, 192, 256, 320]),
    defaultBitrate: 192,
    minBitrate: 96,
    maxBitrate: 320,
  }),
  mp3: Object.freeze({
    format: 'mp3',
    codec: 'libmp3lame',
    container: 'mp3',
    ext: 'mp3',
    contentType: 'audio/mpeg',
    bitrates: Object.freeze([96, 128, 160, 192, 256, 320]),
    defaultBitrate: 192,
    minBitrate: 96,
    maxBitrate: 320,
  }),
});

export const ALLOWED_BITRATES = Object.freeze([64, 96, 128, 160, 192, 256, 320]);
export const LOSSLESS_FORMATS = new Set(['flac', 'wav', 'alac', 'aiff', 'pcm']);
export const BROWSER_UNPLAYABLE_FORMATS = new Set(['wma']);

const FORMAT_ALIASES = Object.freeze({
  opus: 'opus',
  ogg: 'opus',
  oggopus: 'opus',
  aac: 'aac',
  m4a: 'aac',
  mp4: 'aac',
  mp3: 'mp3',
  mpeg: 'mp3',
});

const DEFAULT_CACHE_DIR = path.join(
  os.tmpdir(),
  `tunecloud-transcode-${typeof process.getuid === 'function' ? process.getuid() : 'user'}`
);
const DEFAULT_CACHE_MB = 512;
const DEFAULT_MAX_CONCURRENCY = 2;
const DEFAULT_SUBSONIC_FORMAT = 'mp3';
const KILL_GRACE_MS = 2000;
const MAX_WAIT_QUEUE_MULTIPLIER = 8;

let state = {
  initialized: false,
  ffmpegAvailable: false,
  ffmpegVersion: null,
  ffmpegBin: 'ffmpeg',
  enabled: false,
  cacheDir: DEFAULT_CACHE_DIR,
  cacheMaxBytes: DEFAULT_CACHE_MB * 1024 * 1024,
  cacheWritable: false,
  maxConcurrency: DEFAULT_MAX_CONCURRENCY,
  subsonicDefaultFormat: DEFAULT_SUBSONIC_FORMAT,
};

let activeJobs = 0;
const waitQueue = [];
const activeChildren = new Set();
const inFlightCache = new Map();
let partSeq = 0;
let evictInProgress = false;

function readEnvConfig() {
  const rawEnabled = process.env.TRANSCODE_ENABLED;
  const envEnabled = rawEnabled === undefined || rawEnabled === '' ? true : rawEnabled.toLowerCase() !== 'false' && rawEnabled !== '0';
  const ffmpegBin = (process.env.TRANSCODE_FFMPEG_BIN || 'ffmpeg').trim() || 'ffmpeg';

  const rawMaxConc = parseInt(process.env.TRANSCODE_MAX_CONCURRENCY || String(DEFAULT_MAX_CONCURRENCY), 10);
  const maxConcurrency = Number.isFinite(rawMaxConc) ? Math.max(1, Math.min(8, rawMaxConc)) : DEFAULT_MAX_CONCURRENCY;

  const rawCacheMb = process.env.TRANSCODE_CACHE_MB;
  const parsedCacheMb = rawCacheMb === undefined || rawCacheMb === '' ? DEFAULT_CACHE_MB : Number(rawCacheMb);
  const cacheMaxBytes = Number.isFinite(parsedCacheMb) && parsedCacheMb > 0
    ? Math.round(parsedCacheMb * 1024 * 1024)
    : 0;

  const cacheDir = (process.env.TRANSCODE_CACHE_DIR || DEFAULT_CACHE_DIR).trim() || DEFAULT_CACHE_DIR;

  const rawSubsonicFmt = String(process.env.TRANSCODE_SUBSONIC_DEFAULT_FORMAT || DEFAULT_SUBSONIC_FORMAT).trim().toLowerCase();
  const subsonicDefaultFormat = TRANSCODE_PROFILES[rawSubsonicFmt] ? rawSubsonicFmt : DEFAULT_SUBSONIC_FORMAT;

  return {
    envEnabled,
    ffmpegBin,
    maxConcurrency,
    cacheMaxBytes,
    cacheDir,
    subsonicDefaultFormat,
  };
}

function probeFfmpeg(bin) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok, version = null) => {
      if (settled) return;
      settled = true;
      resolve({ ok, version });
    };
    let child;
    try {
      child = spawn(bin, ['-version'], {
        shell: false,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      finish(false);
      return;
    }
    let out = '';
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      finish(false);
    }, 3000);
    timer.unref?.();

    child.stdout?.on('data', (chunk) => {
      if (out.length < 512) out += chunk.toString('utf8');
    });
    child.on('error', () => {
      clearTimeout(timer);
      finish(false);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) {
        const firstLine = out.split(/\r?\n/)[0]?.trim() || 'ffmpeg';
        finish(true, firstLine);
      } else {
        finish(false);
      }
    });
  });
}

async function prepareCacheDir(dir, maxBytes) {
  if (maxBytes <= 0) return false;
  try {
    await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
    const dirStat = await fs.promises.lstat(dir);
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) return false;
    if (typeof process.getuid === 'function' && dirStat.uid !== process.getuid()) return false;
    if ((dirStat.mode & 0o077) !== 0) {
      await fs.promises.chmod(dir, 0o700);
      const rechecked = await fs.promises.lstat(dir);
      if (!rechecked.isDirectory() || rechecked.isSymbolicLink() || (rechecked.mode & 0o077) !== 0) return false;
    }
    // Verify directory is writable and remove any stale .part files left by a prior crash.
    const probe = path.join(dir, `.probe.${process.pid}.${Date.now()}`);
    await fs.promises.writeFile(probe, '', { mode: 0o600 });
    await fs.promises.unlink(probe).catch(() => {});

    const entries = await fs.promises.readdir(dir, { withFileTypes: true });
    let totalBytes = 0;
    for (const entry of entries) {
      if (!entry.isFile() || entry.isSymbolicLink()) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.name.includes('.part.')) {
        await fs.promises.unlink(fullPath).catch(() => {});
        continue;
      }
      try {
        const st = await fs.promises.lstat(fullPath);
        if (st.isFile() && !st.isSymbolicLink()) totalBytes += st.size;
      } catch {}
    }
    setTranscodeCacheBytes(totalBytes);
    return true;
  } catch {
    return false;
  }
}

export async function initTranscoder(logger = console) {
  const cfg = readEnvConfig();
  const probe = cfg.envEnabled ? await probeFfmpeg(cfg.ffmpegBin) : { ok: false, version: null };
  const cacheWritable = probe.ok ? await prepareCacheDir(cfg.cacheDir, cfg.cacheMaxBytes) : false;

  state = {
    initialized: true,
    ffmpegAvailable: probe.ok,
    ffmpegVersion: probe.version,
    ffmpegBin: cfg.ffmpegBin,
    enabled: cfg.envEnabled && probe.ok,
    cacheDir: cfg.cacheDir,
    cacheMaxBytes: cfg.cacheMaxBytes,
    cacheWritable,
    maxConcurrency: cfg.maxConcurrency,
    subsonicDefaultFormat: cfg.subsonicDefaultFormat,
  };

  if (cfg.envEnabled && !probe.ok) {
    logger?.warn?.('FFmpeg not found — on-the-fly transcoding disabled');
  } else if (state.enabled) {
    const cacheDesc = cacheWritable
      ? `cache ${Math.round(cfg.cacheMaxBytes / (1024 * 1024))}MB @ ${cfg.cacheDir}`
      : 'live pipe only';
    logger?.info?.(`On-the-fly transcoding ready (${probe.version || cfg.ffmpegBin}, concurrency=${cfg.maxConcurrency}, ${cacheDesc})`);
  }

  return getTranscodeCapabilities();
}

export function getTranscodeCapabilities() {
  return {
    enabled: state.enabled,
    formats: state.enabled ? Object.keys(TRANSCODE_PROFILES) : [],
    bitrates: [...ALLOWED_BITRATES],
    defaultFormat: 'opus',
    defaultBitrate: 128,
    cacheEnabled: state.enabled && state.cacheWritable && state.cacheMaxBytes > 0,
    maxConcurrency: state.maxConcurrency,
  };
}

export function isTranscodeEnabled() {
  return state.enabled;
}

export function normalizeTargetFormat(rawFormat, fallback = null) {
  if (rawFormat === undefined || rawFormat === null) return fallback;
  const s = String(rawFormat).trim().toLowerCase();
  if (!s || s === 'raw' || s === 'original') return 'raw';
  if (s === 'auto') return fallback || 'opus';
  return FORMAT_ALIASES[s] || null;
}

export function normalizeTargetBitrate(rawBitrate, profile) {
  if (rawBitrate === undefined || rawBitrate === null || rawBitrate === '') {
    return profile ? profile.defaultBitrate : 0;
  }
  const n = Number(rawBitrate);
  if (!Number.isFinite(n) || n <= 0) return profile ? profile.defaultBitrate : 0;
  const min = profile ? profile.minBitrate : 64;
  const max = profile ? profile.maxBitrate : 320;
  const clamped = Math.max(min, Math.min(max, Math.round(n)));
  // Snap to closest allowed bitrate step to maximize cache hits and keep FFmpeg profiles consistent.
  const choices = profile ? profile.bitrates : ALLOWED_BITRATES;
  let best = choices[0];
  let bestDiff = Math.abs(clamped - best);
  for (const c of choices) {
    const diff = Math.abs(clamped - c);
    if (diff < bestDiff) {
      best = c;
      bestDiff = diff;
    }
  }
  return best;
}

export function normalizeTimeOffset(rawOffset, duration = 0) {
  if (rawOffset === undefined || rawOffset === null || rawOffset === '') return 0;
  const n = Number(rawOffset);
  if (!Number.isFinite(n) || n <= 0) return 0;
  if (Number.isFinite(duration) && duration > 1) {
    return Math.min(n, Math.max(0, duration - 0.5));
  }
  return n;
}

export function sourceBitrateKbps(rawBitrate) {
  const n = Number(rawBitrate);
  if (!Number.isFinite(n) || n <= 0) return 0;
  // Scanner stores bps (e.g. 320000) or kbps in some fixtures; normalize to kbps.
  return n > 10000 ? Math.round(n / 1000) : Math.round(n);
}

/**
 * Resolves whether a request should transcode or bypass directly to the original file.
 * Returns { transcode: false, reason } or { transcode: true, profile, bitrate, timeOffset, estimateContentLength }.
 */
export function resolveTranscodePlan(track, rawParams = {}, { isSubsonic = false } = {}) {
  const rawFormat = rawParams.format != null ? String(rawParams.format).trim().toLowerCase() : '';
  const rawBitrate = rawParams.maxBitRate ?? rawParams.bitrate;
  const parsedBitrate = Number(rawBitrate);
  const hasBitrateParam =
    rawBitrate !== undefined &&
    rawBitrate !== null &&
    String(rawBitrate).trim() !== '' &&
    Number.isFinite(parsedBitrate) &&
    parsedBitrate > 0;
  const timeOffset = normalizeTimeOffset(rawParams.timeOffset ?? rawParams.t, Number(track?.duration || 0));
  const estimateContentLength = rawParams.estimateContentLength === true || String(rawParams.estimateContentLength || '').toLowerCase() === 'true';

  if (!state.enabled) {
    return { transcode: false, reason: 'disabled' };
  }

  if (rawFormat === 'raw' || rawFormat === 'original') {
    return { transcode: false, reason: 'raw_requested' };
  }

  if (!rawFormat && !hasBitrateParam) {
    return { transcode: false, reason: 'no_params' };
  }

  const defaultFormat = isSubsonic ? state.subsonicDefaultFormat : 'opus';
  const targetFormat = normalizeTargetFormat(rawFormat || null, defaultFormat);
  if (!targetFormat || targetFormat === 'raw') {
    return { transcode: false, reason: 'unsupported_format' };
  }

  const profile = TRANSCODE_PROFILES[targetFormat];
  if (!profile) {
    return { transcode: false, reason: 'unsupported_format' };
  }

  const sourceFormat = String(track?.format || path.extname(track?.file_path || '').slice(1) || '').trim().toLowerCase();
  const isLossless = LOSSLESS_FORMATS.has(sourceFormat);
  const srcKbps = sourceBitrateKbps(track?.bitrate);

  let targetBitrate = hasBitrateParam
    ? normalizeTargetBitrate(rawBitrate, profile)
    : profile.defaultBitrate;

  const normalizedSourceAlias = FORMAT_ALIASES[sourceFormat] || sourceFormat;
  const formatExplicit = Boolean(rawFormat && rawFormat !== 'auto');
  const formatMatches = normalizedSourceAlias === profile.format;
  const isBrowserUnplayable = BROWSER_UNPLAYABLE_FORMATS.has(sourceFormat);

  // Smart bypass: avoid pointless lossy -> lossy transcoding when source already fits within target bitrate
  // and no format conversion or seek offset is required.
  if (!isLossless && !isBrowserUnplayable && timeOffset === 0) {
    const canKeepFormat = !formatExplicit || formatMatches;
    if (canKeepFormat && srcKbps > 0 && srcKbps <= Math.round(targetBitrate * 1.1)) {
      return { transcode: false, reason: 'smart_bypass' };
    }
    // Never upscale a lossy source when converting formats (e.g. 128k opus -> mp3 should not encode at 320k).
    if (srcKbps > 0 && targetBitrate > srcKbps) {
      targetBitrate = normalizeTargetBitrate(srcKbps, profile);
    }
  }

  return {
    transcode: true,
    profile,
    bitrate: targetBitrate,
    timeOffset,
    estimateContentLength,
  };
}

export function buildFfmpegArgs(filePath, plan) {
  const { profile, bitrate, timeOffset } = plan;
  const args = ['-nostdin', '-hide_banner', '-loglevel', 'error'];
  if (timeOffset > 0) {
    args.push('-ss', timeOffset.toFixed(3));
  }
  args.push('-i', filePath, '-vn', '-map', '0:a:0');

  if (profile.format === 'opus') {
    args.push('-c:a', 'libopus', '-b:a', `${bitrate}k`, '-vbr', 'on', '-compression_level', '5', '-f', 'ogg');
  } else if (profile.format === 'aac') {
    args.push('-c:a', 'aac', '-b:a', `${bitrate}k`, '-f', 'adts');
  } else {
    args.push('-c:a', 'libmp3lame', '-b:a', `${bitrate}k`, '-f', 'mp3');
  }

  args.push('pipe:1');
  return args;
}

export function estimateTranscodedBytes(duration, bitrateKbps, timeOffset = 0) {
  const dur = Number(duration);
  if (!Number.isFinite(dur) || dur <= 0 || !Number.isFinite(bitrateKbps) || bitrateKbps <= 0) {
    return null;
  }
  const remaining = Math.max(1, dur - Math.max(0, timeOffset));
  return Math.ceil((remaining * bitrateKbps * 1000) / 8);
}

export function buildCacheKey(track, filePath, stat, plan) {
  const fingerprint = track?.audio_hash || filePath;
  const mtimeMs = stat?.mtimeMs ? Math.floor(stat.mtimeMs) : 0;
  const size = stat?.size || 0;
  return crypto
    .createHash('sha256')
    .update(`${fingerprint}|${mtimeMs}|${size}|${plan.profile.format}|${plan.bitrate}`)
    .digest('hex');
}

export function cachePathFor(cacheKey, profile) {
  return path.join(state.cacheDir, `${cacheKey}.${profile.ext}`);
}

export async function openTranscodeCache(cacheKey, profile) {
  if (!state.cacheWritable || state.cacheMaxBytes <= 0) return null;
  const filePath = cachePathFor(cacheKey, profile);
  let handle = null;
  try {
    const lst = await fs.promises.lstat(filePath);
    if (lst.isSymbolicLink() || !lst.isFile() || lst.size === 0) return null;
    const [realDir, realFile] = await Promise.all([
      fs.promises.realpath(state.cacheDir),
      fs.promises.realpath(filePath),
    ]);
    if (!isWithinRoot(realDir, realFile)) return null;
    const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
    handle = await fs.promises.open(realFile, flags);
    const st = await handle.stat();
    if (!st.isFile() || st.size === 0) {
      await handle.close().catch(() => {});
      return null;
    }
    // Touch mtime/atime so LRU eviction keeps recently played tracks.
    const now = new Date();
    await handle.utimes(now, now).catch(() => {});
    return { path: realFile, stat: st, handle };
  } catch {
    if (handle) await handle.close().catch(() => {});
    return null;
  }
}

export async function lookupTranscodeCache(cacheKey, profile) {
  if (!state.cacheWritable || state.cacheMaxBytes <= 0) return null;
  const filePath = cachePathFor(cacheKey, profile);
  try {
    const lst = await fs.promises.lstat(filePath);
    if (lst.isSymbolicLink() || !lst.isFile() || lst.size === 0) return null;
    const [realDir, realFile] = await Promise.all([
      fs.promises.realpath(state.cacheDir),
      fs.promises.realpath(filePath),
    ]);
    if (!isWithinRoot(realDir, realFile)) return null;
    // Touch mtime/atime so LRU eviction keeps recently played tracks.
    const now = new Date();
    fs.promises.utimes(realFile, now, now).catch(() => {});
    return realFile;
  } catch {
    return null;
  }
}

async function evictCacheIfNeeded() {
  if (!state.cacheWritable || state.cacheMaxBytes <= 0 || evictInProgress) return;
  evictInProgress = true;
  try {
    const entries = await fs.promises.readdir(state.cacheDir, { withFileTypes: true });
    const files = [];
    let totalBytes = 0;
    for (const entry of entries) {
      if (!entry.isFile() || entry.name.includes('.part.') || entry.name.startsWith('.')) continue;
      const fullPath = path.join(state.cacheDir, entry.name);
      try {
        const st = await fs.promises.stat(fullPath);
        totalBytes += st.size;
        files.push({ fullPath, size: st.size, atimeMs: Math.max(st.atimeMs || 0, st.mtimeMs || 0) });
      } catch {}
    }
    if (totalBytes > state.cacheMaxBytes) {
      files.sort((a, b) => a.atimeMs - b.atimeMs);
      for (const f of files) {
        if (totalBytes <= state.cacheMaxBytes * 0.85) break;
        try {
          await fs.promises.unlink(f.fullPath);
          totalBytes -= f.size;
        } catch {}
      }
    }
    setTranscodeCacheBytes(Math.max(0, totalBytes));
  } catch {
    // Cache directory unavailable; non-fatal.
  } finally {
    evictInProgress = false;
  }
}

export async function getTranscodeCacheStats() {
  if (!state.cacheWritable || state.cacheMaxBytes <= 0) {
    return {
      enabled: false,
      files: 0,
      bytes: 0,
      maxBytes: state.cacheMaxBytes,
    };
  }
  try {
    const entries = await fs.promises.readdir(state.cacheDir, { withFileTypes: true });
    let files = 0;
    let bytes = 0;
    for (const entry of entries) {
      if (!entry.isFile() || entry.name.includes('.part.') || entry.name.startsWith('.')) continue;
      try {
        const st = await fs.promises.stat(path.join(state.cacheDir, entry.name));
        files += 1;
        bytes += st.size;
      } catch {}
    }
    setTranscodeCacheBytes(bytes);
    return {
      enabled: true,
      files,
      bytes,
      maxBytes: state.cacheMaxBytes,
    };
  } catch {
    return { enabled: false, files: 0, bytes: 0, maxBytes: state.cacheMaxBytes };
  }
}

export async function clearTranscodeCache() {
  if (!state.cacheWritable) return { clearedFiles: 0, clearedBytes: 0 };
  let clearedFiles = 0;
  let clearedBytes = 0;
  try {
    const entries = await fs.promises.readdir(state.cacheDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || entry.name.includes('.part.') || entry.name.startsWith('.')) continue;
      const fullPath = path.join(state.cacheDir, entry.name);
      try {
        const st = await fs.promises.stat(fullPath);
        await fs.promises.unlink(fullPath);
        clearedFiles += 1;
        clearedBytes += st.size;
      } catch {}
    }
  } catch {}
  setTranscodeCacheBytes(0);
  return { clearedFiles, clearedBytes };
}

function acquireSlot(signal) {
  if (signal?.aborted) {
    return Promise.reject(new Error('Aborted while waiting for transcode slot'));
  }
  if (activeJobs < state.maxConcurrency) {
    activeJobs += 1;
    transcodeOpened();
    return Promise.resolve(() => releaseSlot());
  }
  const maxQueue = Math.max(8, state.maxConcurrency * MAX_WAIT_QUEUE_MULTIPLIER);
  if (waitQueue.length >= maxQueue) {
    const err = new Error('Transcode queue full');
    err.code = 'TRANSCODE_BUSY';
    return Promise.reject(err);
  }
  return new Promise((resolve, reject) => {
    const entry = {
      resolve: () => {
        activeJobs += 1;
        transcodeOpened();
        resolve(() => releaseSlot());
      },
      reject,
    };
    const onAbort = () => {
      const idx = waitQueue.indexOf(entry);
      if (idx >= 0) waitQueue.splice(idx, 1);
      reject(new Error('Aborted while waiting for transcode slot'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    const origResolve = entry.resolve;
    entry.resolve = () => {
      signal?.removeEventListener('abort', onAbort);
      origResolve();
    };
    waitQueue.push(entry);
  });
}

function releaseSlot() {
  activeJobs = Math.max(0, activeJobs - 1);
  transcodeClosed();
  const next = waitQueue.shift();
  if (next) next.resolve();
}

function killChildSafely(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  try {
    child.kill('SIGTERM');
  } catch {}
  const timer = setTimeout(() => {
    if (child.exitCode === null) {
      try { child.kill('SIGKILL'); } catch {}
    }
  }, KILL_GRACE_MS);
  timer.unref?.();
}

/**
 * Ensures a cached transcode exists for (cacheKey, plan) via single-flight background job.
 * Used when a small Range probe (e.g. Safari bytes=0-1) or duplicate concurrent request arrives.
 */
export async function ensureCachedTranscode(filePath, cacheKey, plan, signal = null) {
  if (signal?.aborted) throw new Error('Aborted');
  const existing = await lookupTranscodeCache(cacheKey, plan.profile);
  if (existing) return existing;

  let job = inFlightCache.get(cacheKey);
  if (!job) {
    if (!state.cacheWritable || state.cacheMaxBytes <= 0) return null;
    job = createCacheOnlyJob(filePath, cacheKey, plan);
    inFlightCache.set(cacheKey, job);
    job.promise.finally(() => {
      if (inFlightCache.get(cacheKey) === job) inFlightCache.delete(cacheKey);
    });
  }

  job.addWaiter?.();
  try {
    return await raceWithAbort(job.promise, signal);
  } finally {
    job.removeWaiter?.();
  }
}

function raceWithAbort(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new Error('Aborted'));
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new Error('Aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (val) => { signal.removeEventListener('abort', onAbort); resolve(val); },
      (err) => { signal.removeEventListener('abort', onAbort); reject(err); },
    );
  });
}

function createCacheOnlyJob(filePath, cacheKey, plan) {
  const finalPath = cachePathFor(cacheKey, plan.profile);
  const partPath = path.join(state.cacheDir, `${cacheKey}.part.${process.pid}.${++partSeq}`);
  const jobController = new AbortController();
  let waiters = 0;
  let runningChild = null;
  let runningFileOut = null;

  const abortJob = () => {
    if (jobController.signal.aborted) return;
    jobController.abort();
    if (runningChild) {
      killChildSafely(runningChild);
      runningChild.stdout?.destroy();
      runningChild.stderr?.destroy();
    }
    if (runningFileOut && !runningFileOut.destroyed) runningFileOut.destroy();
    fs.promises.unlink(partPath).catch(() => {});
  };

  const addWaiter = () => {
    waiters += 1;
  };
  const removeWaiter = () => {
    waiters = Math.max(0, waiters - 1);
    if (waiters === 0) {
      abortJob();
    }
  };

  const promise = (async () => {
    let release;
    try {
      release = await acquireSlot(jobController.signal);
    } catch {
      return null;
    }
    if (jobController.signal.aborted) {
      release();
      return null;
    }
    return new Promise((resolve) => {
      let settled = false;
      const done = (result) => {
        if (settled) return;
        settled = true;
        runningChild = null;
        runningFileOut = null;
        release();
        resolve(result);
      };

      let child;
      let fileOut;
      try {
        fileOut = fs.createWriteStream(partPath);
        child = spawn(state.ffmpegBin, buildFfmpegArgs(filePath, plan), {
          shell: false,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch {
        fileOut?.destroy();
        fs.promises.unlink(partPath).catch(() => {});
        done(null);
        return;
      }

      runningChild = child;
      runningFileOut = fileOut;
      activeChildren.add(child);
      let wroteBytes = 0;
      let fileErr = false;

      if (jobController.signal.aborted) {
        killChildSafely(child);
        fileOut.destroy();
        fs.promises.unlink(partPath).catch(() => {});
      }

      fileOut.on('error', () => {
        fileErr = true;
        killChildSafely(child);
      });

      child.stdout.on('data', (chunk) => {
        wroteBytes += chunk.length;
        if (!fileErr && !jobController.signal.aborted && !fileOut.destroyed) {
          fileOut.write(chunk);
        }
      });

      child.stderr.resume();

      child.on('error', () => {
        activeChildren.delete(child);
        fileOut.destroy();
        fs.promises.unlink(partPath).catch(() => {});
        recordTranscodeRequest(plan.profile.format, 'error');
        done(null);
      });

      child.on('close', (code) => {
        activeChildren.delete(child);
        if (code === 0 && !fileErr && !jobController.signal.aborted && wroteBytes > 0) {
          fileOut.end((endErr) => {
            if (endErr || fileErr || jobController.signal.aborted) {
              fs.promises.unlink(partPath).catch(() => {});
              done(null);
              return;
            }
            fs.promises.rename(partPath, finalPath)
              .then(() => {
                evictCacheIfNeeded();
                done(finalPath);
              })
              .catch(() => {
                fs.promises.unlink(partPath).catch(() => {});
                done(null);
              });
          });
        } else {
          fileOut.destroy();
          fs.promises.unlink(partPath).catch(() => {});
          if (code !== 0 && !jobController.signal.aborted) recordTranscodeRequest(plan.profile.format, 'error');
          done(null);
        }
      });
    });
  })();

  return { promise, addWaiter, removeWaiter };
}

/**
 * Starts a live FFmpeg transcode stream. When cacheKey is provided and cache is writable
 * (and timeOffset === 0), tees stdout into a .part file and atomically commits it on clean EOF
 * so subsequent seeks and plays are served from cache via HTTP 206 Range.
 */
export async function createLiveTranscodeStream(filePath, plan, { cacheKey = null, signal = null } = {}) {
  const release = await acquireSlot(signal);
  const shouldWriteCache = Boolean(cacheKey && plan.timeOffset === 0 && state.cacheWritable && state.cacheMaxBytes > 0);
  const finalPath = shouldWriteCache ? cachePathFor(cacheKey, plan.profile) : null;
  const partPath = shouldWriteCache
    ? path.join(state.cacheDir, `${cacheKey}.part.${process.pid}.${++partSeq}`)
    : null;

  const args = buildFfmpegArgs(filePath, plan);
  let child;
  try {
    child = spawn(state.ffmpegBin, args, {
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    release();
    recordTranscodeRequest(plan.profile.format, 'error');
    throw err;
  }

  activeChildren.add(child);

  const output = new PassThrough();
  let fileOut = null;
  let fileErr = false;
  let wroteBytes = 0;
  let clientAborted = false;
  let released = false;

  const releaseOnce = () => {
    if (released) return;
    released = true;
    release();
  };

  let resolveCacheJob;
  let cacheJobRegistered = false;
  if (shouldWriteCache && !inFlightCache.has(cacheKey)) {
    const cachePromise = new Promise((r) => { resolveCacheJob = r; });
    const entry = { promise: cachePromise };
    inFlightCache.set(cacheKey, entry);
    cacheJobRegistered = true;
    cachePromise.finally(() => {
      if (inFlightCache.get(cacheKey) === entry) inFlightCache.delete(cacheKey);
    });
  }

  const settleCacheJob = (resultPath) => {
    if (cacheJobRegistered && resolveCacheJob) {
      const fn = resolveCacheJob;
      resolveCacheJob = null;
      fn(resultPath);
    }
  };

  if (partPath) {
    try {
      fileOut = fs.createWriteStream(partPath);
      fileOut.on('error', () => {
        fileErr = true;
        try { fileOut.destroy(); } catch {}
        fs.promises.unlink(partPath).catch(() => {});
        settleCacheJob(null);
      });
    } catch {
      fileOut = null;
      fileErr = true;
    }
  }

  const abort = () => {
    if (clientAborted) return;
    clientAborted = true;
    killChildSafely(child);
    // Destroy stdio pipes so a backpressured/paused stdout cannot prevent child 'close' from firing
    // and leaking the concurrency slot after ffmpeg has already exited.
    child.stdout?.destroy();
    child.stderr?.destroy();
    if (fileOut && !fileOut.destroyed) {
      fileOut.destroy();
    }
    if (partPath) {
      fs.promises.unlink(partPath).catch(() => {});
    }
    settleCacheJob(null);
    if (!output.destroyed) output.destroy();
    if (child.exitCode !== null || child.signalCode !== null) {
      activeChildren.delete(child);
      signal?.removeEventListener('abort', abort);
      releaseOnce();
    }
  };

  if (signal) {
    if (signal.aborted) {
      abort();
      activeChildren.delete(child);
      releaseOnce();
      throw new Error('Aborted');
    } else {
      signal.addEventListener('abort', abort, { once: true });
    }
  }

  child.stdout.on('data', (chunk) => {
    wroteBytes += chunk.length;
    if (fileOut && !fileErr && !fileOut.destroyed && !clientAborted) {
      fileOut.write(chunk);
    }
    if (!output.destroyed) {
      if (!output.write(chunk)) {
        child.stdout.pause();
        output.once('drain', () => {
          // Resume even if ffmpeg already exited (exitCode === 0): the OS pipe still holds
          // buffered audio that must be drained to EOF so the track finishes and 'close' fires.
          if (!clientAborted && !output.destroyed && !child.stdout.destroyed) {
            child.stdout.resume();
          }
        });
      }
    }
  });

  child.stderr.resume();

  child.on('error', (err) => {
    activeChildren.delete(child);
    signal?.removeEventListener('abort', abort);
    releaseOnce();
    if (fileOut && !fileOut.destroyed) fileOut.destroy();
    if (partPath) fs.promises.unlink(partPath).catch(() => {});
    settleCacheJob(null);
    recordTranscodeRequest(plan.profile.format, 'error');
    if (!output.destroyed) output.destroy(err);
  });

  child.on('close', (code) => {
    activeChildren.delete(child);
    signal?.removeEventListener('abort', abort);
    releaseOnce();

    if (code === 0 && !clientAborted && !fileErr && wroteBytes > 0 && fileOut && partPath && finalPath) {
      fileOut.end((endErr) => {
        if (endErr || fileErr || clientAborted) {
          fs.promises.unlink(partPath).catch(() => {});
          settleCacheJob(null);
          return;
        }
        fs.promises.rename(partPath, finalPath)
          .then(() => {
            settleCacheJob(finalPath);
            evictCacheIfNeeded();
          })
          .catch(() => {
            fs.promises.unlink(partPath).catch(() => {});
            settleCacheJob(null);
          });
      });
    } else {
      if (fileOut && !fileOut.destroyed) fileOut.destroy();
      if (partPath) fs.promises.unlink(partPath).catch(() => {});
      settleCacheJob(null);
      if (code !== 0 && !clientAborted) {
        recordTranscodeRequest(plan.profile.format, 'error');
      }
    }

    if (!output.destroyed && !output.writableEnded) {
      output.end();
    }
  });

  output.on('close', () => {
    if (!output.writableEnded) {
      abort();
    }
  });

  return { stream: output, abort };
}

export function getActiveTranscodeProcessCount() {
  return activeChildren.size;
}

export async function shutdownTranscoder() {
  for (const child of Array.from(activeChildren)) {
    killChildSafely(child);
  }
  while (waitQueue.length > 0) {
    const entry = waitQueue.shift();
    entry.reject(new Error('Transcoder shutting down'));
  }
  inFlightCache.clear();
}

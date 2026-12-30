import fs from 'fs';
import path from 'path';
import * as mm from 'music-metadata';
import { isWithinRoot } from './paths.js';
import { filterSyncedLrc, parseImportedLyrics } from './lyrics/lrc.js';
import { parseTtml } from './lyrics/ttml.js';
import {
  tidy,
  cleanTrackTitle,
  cleanTrackArtist,
  extractPrimaryArtist,
  splitTrackArtistAndTitle,
} from './lyrics/trackname.js';
import { prepareTrackMeta } from './lyrics/trackmatch.js';
import {
  MAX_LRCLIB_MANUAL_ATTEMPTS,
  DECORATED_MAX_DURATION_DIFF_MS,
  buildLrclibVariants,
  buildLrclibAttempts,
  evaluateLrclibCandidate,
} from './lyrics/lrclib-search.js';

export {
  cleanTrackTitle,
  cleanTrackArtist,
  extractPrimaryArtist,
  splitTrackArtistAndTitle,
};

const LRCLIB_API_BASE = 'https://lrclib.net/api';
const USER_AGENT = 'TuneCloud/1.0 (https://github.com/skippingclass/TuneCloud)';
const DEFAULT_LRCLIB_TIMEOUT_MS = 4500;
const MIN_ATTEMPT_BUDGET_MS = 700;
const PER_REQUEST_MAX_TIMEOUT_MS = 2500;
const PER_REQUEST_MIN_TIMEOUT_MS = 500;
const MIN_REQUEST_GAP_MS = 250;
const MAX_JSON_RESPONSE_BYTES = 1024 * 1024;
const MAX_MANUAL_CANDIDATES = 30;

export const MAX_LYRICS_FILE_SIZE = 128 * 1024; // 128 KB

export function isSafeFilename(name) {
  if (typeof name !== 'string' || !name.trim()) return false;
  if (name.includes('/') || name.includes('\\') || name.includes('\0')) return false;
  if (name === '.' || name === '..' || name.startsWith('..')) return false;
  return path.basename(name) === name;
}

export function isWithinDirectory(parentDir, targetPath) {
  return isWithinRoot(parentDir, targetPath);
}

function buildLocalLyricCandidates(trackPath, cleanTitle) {
  if (!trackPath || typeof trackPath !== 'string') return null;
  const dir = path.dirname(trackPath);
  const base = path.basename(trackPath, path.extname(trackPath));
  const candidateNames = [`${base}.ttml`, `${base}.lrc`, `${base}.txt`];

  if (cleanTitle && typeof cleanTitle === 'string') {
    const trimmed = cleanTitle.trim();
    if (isSafeFilename(trimmed) && trimmed !== base) {
      candidateNames.push(`${trimmed}.ttml`, `${trimmed}.lrc`, `${trimmed}.txt`);
    }
  }
  return { dir, candidateNames };
}

function formatLocalLyrics(rawContent, filename = '', durationMs = 0) {
  const content = String(rawContent || '').replace(/^\uFEFF/, '').trim();
  if (!content) return null;
  if (filename.toLowerCase().endsWith('.ttml') || /<(?:[\w-]+:)?tt\b/i.test(content)) {
    const ttml = parseTtml(content, durationMs);
    return ttml ? { ...ttml, source: 'local' } : null;
  }
  const lrc = filterSyncedLrc(content);
  if (lrc) {
    if (lrc.enhancedLyrics) {
      return {
        synced: true,
        type: 'syllable',
        lyrics: lrc.lyrics,
        enhancedLyrics: lrc.enhancedLyrics,
        source: 'local',
      };
    }
    return {
      synced: true,
      type: 'line',
      lyrics: content,
      source: 'local',
    };
  }
  return {
    synced: false,
    type: 'plain',
    lyrics: content,
    source: 'local',
  };
}

/**
 * Try reading local .lrc or .txt files near the audio file (synchronous version kept for unit tests)
 */
export function readLocalLyrics(trackPath, cleanTitle, { durationMs = 0 } = {}) {
  const built = buildLocalLyricCandidates(trackPath, cleanTitle);
  if (!built) return null;
  const { dir, candidateNames } = built;

  let realMusicDir = null;
  if (process.env.MUSIC_DIR) {
    try {
      realMusicDir = fs.realpathSync(process.env.MUSIC_DIR);
    } catch {
      return null;
    }
  }

  for (const name of candidateNames) {
    const candidatePath = path.join(dir, name);
    try {
      if (!fs.existsSync(candidatePath)) continue;

      const realCandidate = fs.realpathSync(candidatePath);
      const allowedRoot = realMusicDir || fs.realpathSync(dir);
      if (!isWithinDirectory(allowedRoot, realCandidate)) {
        continue;
      }

      const stat = fs.statSync(realCandidate);
      if (!stat.isFile() || stat.size > MAX_LYRICS_FILE_SIZE) continue;

      const parsed = formatLocalLyrics(fs.readFileSync(realCandidate, 'utf8'), name, durationMs);
      if (parsed) return parsed;
    } catch {}
  }
  return null;
}

/**
 * Non-blocking async version of readLocalLyrics for HTTP route handlers
 */
export async function readLocalLyricsAsync(trackPath, cleanTitle, { durationMs = 0 } = {}) {
  const built = buildLocalLyricCandidates(trackPath, cleanTitle);
  if (!built) return null;
  const { dir, candidateNames } = built;

  let realMusicDir = null;
  if (process.env.MUSIC_DIR) {
    try {
      realMusicDir = await fs.promises.realpath(process.env.MUSIC_DIR);
    } catch {
      return null;
    }
  }

  for (const name of candidateNames) {
    const candidatePath = path.join(dir, name);
    try {
      const realCandidate = await fs.promises.realpath(candidatePath);
      const allowedRoot = realMusicDir || (await fs.promises.realpath(dir));
      if (!isWithinDirectory(allowedRoot, realCandidate)) {
        continue;
      }

      const stat = await fs.promises.stat(realCandidate);
      if (!stat.isFile() || stat.size > MAX_LYRICS_FILE_SIZE) continue;

      const parsed = formatLocalLyrics(await fs.promises.readFile(realCandidate, 'utf8'), name, durationMs);
      if (parsed) return parsed;
    } catch {}
  }
  return null;
}

/**
 * Try reading embedded lyrics from ID3/Vorbis tags inside the audio file
 */
export async function readEmbeddedLyrics(trackPath, { durationMs = 0 } = {}) {
  if (!trackPath) return null;
  try {
    let realTarget = trackPath;
    if (process.env.MUSIC_DIR) {
      const [realMusicDir, realFile] = await Promise.all([
        fs.promises.realpath(process.env.MUSIC_DIR),
        fs.promises.realpath(trackPath),
      ]);
      if (!isWithinDirectory(realMusicDir, realFile)) return null;
      realTarget = realFile;
    }
    const st = await fs.promises.stat(realTarget);
    if (!st.isFile()) return null;
    const metadata = await mm.parseFile(realTarget, { skipCovers: true });
    let text = null;

    // 1. common.lyrics
    if (metadata.common?.lyrics) {
      if (Array.isArray(metadata.common.lyrics)) {
        const entries = metadata.common.lyrics;
        const timed = entries.find(entry => entry && Array.isArray(entry.syncText) && entry.syncText.length && entry.timeStampFormat === 2);
        if (timed) {
          text = timed.syncText
            .filter(line => line && Number.isFinite(Number(line.timestamp)))
            .map(line => {
              const totalMs = Math.round(Math.max(0, Number(line.timestamp)));
              const mins = Math.floor(totalMs / 60000);
              const secs = Math.floor((totalMs % 60000) / 1000);
              const frac = totalMs % 1000;
              const lineText = String(line.text || '').replace(/\r?\n+/g, ' ');
              return `[${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(frac).padStart(3, '0')}]${lineText}`;
            }).join('\n');
        } else {
          text = entries.map(entry => typeof entry === 'string' ? entry : entry?.text || '').filter(Boolean).join('\n');
        }
      } else if (typeof metadata.common.lyrics === 'string') {
        text = metadata.common.lyrics;
      }
    }

    // 2. ID3 USLT / SYLT
    if (!text && metadata.native) {
      for (const format of Object.values(metadata.native)) {
        if (!Array.isArray(format)) continue;
        for (const tag of format) {
          if (!tag) continue;
          const id = (tag.id || '').toUpperCase();
          if (id === 'USLT' || id === 'SYLT' || id === 'LYRICS' || id === 'UNSYNCEDLYRICS') {
            if (typeof tag.value === 'string' && tag.value.trim()) {
              text = tag.value;
              break;
            } else if (tag.value && typeof tag.value.text === 'string' && tag.value.text.trim()) {
              text = tag.value.text;
              break;
            }
          }
        }
        if (text) break;
      }
    }

    if (text && text.trim()) {
      const clean = text.trim();
      const parsed = parseImportedLyrics(clean, { source: 'embedded', durationMs });
      if (parsed) return parsed;
      if (/<(?:[\w-]+:)?tt\b/i.test(clean)) return null;
      return {
        synced: false,
        type: 'plain',
        lyrics: clean,
        source: 'embedded',
      };
    }
  } catch {}
  return null;
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchLrclibJson(url, { timeoutMs = PER_REQUEST_MAX_TIMEOUT_MS, fetchImpl = globalThis.fetch } = {}) {
  const clampedTimeout = Math.max(PER_REQUEST_MIN_TIMEOUT_MS, Math.min(PER_REQUEST_MAX_TIMEOUT_MS, Number(timeoutMs) || PER_REQUEST_MAX_TIMEOUT_MS));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), clampedTimeout);
  try {
    const res = await fetchImpl(url, {
      signal: controller.signal,
      redirect: 'error',
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json',
      },
    });
    if (!res || typeof res.status !== 'number') {
      return { status: 'unavailable' };
    }
    if (!res.ok) {
      await res.body?.cancel?.().catch(() => {});
      if (res.status === 404) return { status: 'not_found' };
      if (res.status === 429) return { status: 'rate_limited' };
      if (res.status >= 500) return { status: 'unavailable' };
      return { status: 'http_error' };
    }
    const contentLengthHeader = res.headers?.get?.('content-length');
    const contentLength = contentLengthHeader != null ? parseInt(contentLengthHeader, 10) : NaN;
    if (Number.isFinite(contentLength) && contentLength > MAX_JSON_RESPONSE_BYTES) {
      await res.body?.cancel?.().catch(() => {});
      return { status: 'unavailable' };
    }
    if (!res.body) {
      if (typeof res.text === 'function') {
        const text = await res.text();
        if (Buffer.byteLength(text, 'utf8') > MAX_JSON_RESPONSE_BYTES) return { status: 'unavailable' };
        return { status: 'ok', data: JSON.parse(text) };
      }
      if (typeof res.json === 'function') {
        return { status: 'ok', data: await res.json() };
      }
      return { status: 'unavailable' };
    }
    const chunks = [];
    let totalBytes = 0;
    for await (const chunk of res.body) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > MAX_JSON_RESPONSE_BYTES) {
        controller.abort();
        await res.body?.cancel?.().catch(() => {});
        return { status: 'unavailable' };
      }
      chunks.push(buf);
    }
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return { status: 'ok', data };
  } catch {
    return { status: 'unavailable' };
  } finally {
    clearTimeout(timer);
  }
}

function buildSyncedResult(cand) {
  if (typeof cand?.syncedLyrics !== 'string' || !cand.syncedLyrics.trim()) return null;
  const lrc = filterSyncedLrc(cand.syncedLyrics);
  if (!lrc) return null;
  const out = {
    synced: true,
    type: lrc.enhancedLyrics ? 'syllable' : 'line',
    lyrics: lrc.lyrics,
    source: 'lrclib',
  };
  if (lrc.enhancedLyrics) out.enhancedLyrics = lrc.enhancedLyrics;
  return out;
}

function buildPlainResult(cand) {
  if (typeof cand?.plainLyrics !== 'string' || !cand.plainLyrics.trim()) return null;
  return {
    synced: false,
    type: 'plain',
    lyrics: cand.plainLyrics.trim(),
    source: 'lrclib',
  };
}

function candidateToResult(cand) {
  return buildSyncedResult(cand) || buildPlainResult(cand);
}

function isBetterScoredEntry(next, current) {
  if (!current) return true;
  if (next.score !== current.score) return next.score > current.score;
  const nextDelta = next.durationDeltaMs ?? Infinity;
  const curDelta = current.durationDeltaMs ?? Infinity;
  return nextDelta < curDelta;
}

function shouldEarlyExitSynced(entry) {
  if (!entry?.result?.synced) return false;
  if (entry.titleKind === 'exact' && entry.durationCompatible) return true;
  if (entry.titleKind === 'decorated' && entry.durationDeltaMs !== null && entry.durationDeltaMs <= DECORATED_MAX_DURATION_DIFF_MS) {
    return true;
  }
  return false;
}

/**
 * Fetch lyrics from LRCLIB using prioritized multi-variant /api/get and /api/search attempts
 * with strict identity, version, and duration validation.
 */
export async function fetchLrclibLyrics(meta, opts = {}) {
  const rawTitle = tidy(meta?.title);
  if (!rawTitle) return null;

  const totalTimeout = Math.max(1000, Number(opts.timeoutMs) || DEFAULT_LRCLIB_TIMEOUT_MS);
  const deadline = Date.now() + totalTimeout;
  const fetchImpl = opts.fetchImpl || globalThis.fetch;

  const target = prepareTrackMeta(meta);
  if (!tidy(target.expectedTitle || target.title)) return null;

  const variants = buildLrclibVariants(meta);
  const attempts = buildLrclibAttempts(variants);
  if (attempts.length === 0) return null;

  const seenIds = new Set();
  let bestSynced = null;
  let bestPlain = null;

  for (let i = 0; i < attempts.length; i++) {
    if (i > 0) {
      const remainingBeforeGap = deadline - Date.now();
      if (remainingBeforeGap - MIN_REQUEST_GAP_MS < MIN_ATTEMPT_BUDGET_MS) break;
      await sleepMs(MIN_REQUEST_GAP_MS);
    }

    const remaining = deadline - Date.now();
    if (remaining < MIN_ATTEMPT_BUDGET_MS) break;

    const attempt = attempts[i];
    const url = `${LRCLIB_API_BASE}/${attempt.kind}?${attempt.params.toString()}`;
    const perRequestTimeout = Math.max(PER_REQUEST_MIN_TIMEOUT_MS, Math.min(PER_REQUEST_MAX_TIMEOUT_MS, remaining));
    const response = await fetchLrclibJson(url, { timeoutMs: perRequestTimeout, fetchImpl });

    if (response.status === 'not_found' || response.status === 'http_error') {
      continue;
    }
    if (response.status === 'rate_limited' || response.status === 'unavailable') {
      break;
    }

    const items = attempt.kind === 'get'
      ? (response.data && typeof response.data === 'object' && !Array.isArray(response.data) ? [response.data] : [])
      : (Array.isArray(response.data) ? response.data : []);

    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const rawIdKey = item.id !== undefined && item.id !== null ? String(item.id).trim() : '';
      const hasAnyLyrics = (typeof item.syncedLyrics === 'string' && item.syncedLyrics.trim().length > 0)
        || (typeof item.plainLyrics === 'string' && item.plainLyrics.trim().length > 0);
      if (!hasAnyLyrics) continue;
      if (!rawIdKey && attempt.kind !== 'get') continue;
      if (rawIdKey) {
        if (seenIds.has(rawIdKey)) continue;
        seenIds.add(rawIdKey);
      }

      const evaluated = evaluateLrclibCandidate(target, item, {
        allowOmittedExactFields: attempt.kind === 'get',
      });
      if (!evaluated.valid) continue;

      const syncedResult = buildSyncedResult(item);
      if (syncedResult) {
        const entry = {
          result: syncedResult,
          score: evaluated.score,
          titleKind: evaluated.titleKind,
          durationDeltaMs: evaluated.durationDeltaMs,
          durationCompatible: evaluated.durationCompatible,
        };
        if (isBetterScoredEntry(entry, bestSynced)) {
          bestSynced = entry;
        }
        continue;
      }

      const plainResult = buildPlainResult(item);
      if (plainResult) {
        const plainScore = evaluated.hasSynced ? evaluated.score - 30 : evaluated.score;
        const entry = {
          result: plainResult,
          score: plainScore,
          titleKind: evaluated.titleKind,
          durationDeltaMs: evaluated.durationDeltaMs,
          durationCompatible: evaluated.durationCompatible,
        };
        if (isBetterScoredEntry(entry, bestPlain)) {
          bestPlain = entry;
        }
      }
    }

    if (shouldEarlyExitSynced(bestSynced)) {
      break;
    }
  }

  return bestSynced?.result || bestPlain?.result || null;
}

export async function searchLrclibCandidates(meta, opts = {}) {
  const rawTitle = tidy(meta?.title);
  if (!rawTitle) return [];

  const totalTimeout = Math.max(1000, Number(opts.timeoutMs) || DEFAULT_LRCLIB_TIMEOUT_MS);
  const deadline = Date.now() + totalTimeout;
  const fetchImpl = opts.fetchImpl || globalThis.fetch;

  const target = prepareTrackMeta(meta);
  const variants = buildLrclibVariants(meta);
  const attempts = buildLrclibAttempts(variants, {
    maxAttempts: MAX_LRCLIB_MANUAL_ATTEMPTS,
    searchOnly: true,
  });
  if (attempts.length === 0) return [];

  const seenIds = new Set();
  const collected = [];

  for (let i = 0; i < attempts.length; i++) {
    if (i > 0) {
      const remainingBeforeGap = deadline - Date.now();
      if (remainingBeforeGap - MIN_REQUEST_GAP_MS < MIN_ATTEMPT_BUDGET_MS) break;
      await sleepMs(MIN_REQUEST_GAP_MS);
    }

    const remaining = deadline - Date.now();
    if (remaining < MIN_ATTEMPT_BUDGET_MS) break;

    const attempt = attempts[i];
    const url = `${LRCLIB_API_BASE}/${attempt.kind}?${attempt.params.toString()}`;
    const perRequestTimeout = Math.max(PER_REQUEST_MIN_TIMEOUT_MS, Math.min(PER_REQUEST_MAX_TIMEOUT_MS, remaining));
    const response = await fetchLrclibJson(url, { timeoutMs: perRequestTimeout, fetchImpl });

    if (response.status === 'not_found' || response.status === 'http_error') {
      continue;
    }
    if (response.status === 'rate_limited' || response.status === 'unavailable') {
      break;
    }

    if (!Array.isArray(response.data)) continue;
    for (const item of response.data) {
      const id = String(item?.id ?? '').trim();
      if (!/^\d+$/.test(id)) continue;
      if (seenIds.has(id)) continue;
      const hasSynced = typeof item.syncedLyrics === 'string' && item.syncedLyrics.trim().length > 0;
      const hasPlain = typeof item.plainLyrics === 'string' && item.plainLyrics.trim().length > 0;
      if (!hasSynced && !hasPlain) continue;
      seenIds.add(id);

      const evaluated = evaluateLrclibCandidate(target, item);
      collected.push({
        candidate: {
          id,
          providerId: 'lrclib',
          sourceName: 'LRCLIB',
          title: String(item.trackName || item.name || '').trim(),
          artist: String(item.artistName || '').trim(),
          durationSec: Number(item.duration || 0) > 0 ? Math.round(Number(item.duration)) : 0,
          syncType: hasSynced ? 'line' : 'plain',
        },
        evaluated,
        order: collected.length,
      });
    }
  }

  collected.sort((a, b) => {
    if (a.evaluated.valid !== b.evaluated.valid) {
      return a.evaluated.valid ? -1 : 1;
    }
    if (a.evaluated.valid && b.evaluated.valid) {
      if (b.evaluated.score !== a.evaluated.score) {
        return b.evaluated.score - a.evaluated.score;
      }
      const aDelta = a.evaluated.durationDeltaMs ?? Infinity;
      const bDelta = b.evaluated.durationDeltaMs ?? Infinity;
      if (aDelta !== bDelta) return aDelta - bDelta;
    }
    return a.order - b.order;
  });

  return collected.slice(0, MAX_MANUAL_CANDIDATES).map((entry) => entry.candidate);
}

export async function fetchLrclibCandidate(candidateId, _meta, opts = {}) {
  const id = String(candidateId || '').trim();
  if (!/^\d+$/.test(id)) return null;
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const timeoutMs = Number(opts.timeoutMs) || PER_REQUEST_MAX_TIMEOUT_MS;
  const response = await fetchLrclibJson(`${LRCLIB_API_BASE}/get/${encodeURIComponent(id)}`, {
    timeoutMs,
    fetchImpl,
  });
  if (response.status !== 'ok' || !response.data || typeof response.data !== 'object') return null;
  return candidateToResult(response.data);
}

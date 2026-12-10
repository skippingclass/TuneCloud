import fs from 'fs';
import path from 'path';
import * as mm from 'music-metadata';
import { isWithinRoot } from './paths.js';
import { filterSyncedLrc, parseImportedLyrics } from './lyrics/lrc.js';
import { parseTtml } from './lyrics/ttml.js';
import { matchCandidate, prepareTrackMeta } from './lyrics/trackmatch.js';

const USER_AGENT = 'TuneCloud/1.0 (https://github.com/skippingclass/TuneCloud)';
const FETCH_TIMEOUT_MS = 4000;
const MAX_JSON_RESPONSE_BYTES = 1024 * 1024;
const MAX_META_LEN = 512;

// Bracketed noise: (Official Video), [4K], (Lyrics), (MV), (Премьера), (текст песни), etc.
const BRACKETED_NOISE = /[[(]\s*(?:(?:official\s*)?(?:music\s*)?(?:video|audio|lyrics?(?:\s*video)?|visuali[sz]er|mv|m\/v|hd|hq|live|clip(?:\s*officiel)?|videoclip|клип|текст(?:\s*песни)?|official)\s*|(?:4k|1080p|премьера)[^()[\]]*)[\])]/gi;
const CHAPTER_TAIL = /\s*[|｜].*$/g;
const FEATURE_BRACKET = /\s*[[(]\s*(?:feat|ft)\.?\s[^()[\]]*[)\]]/gi;
const FEATURE_TAIL = /\s+(?:feat|ft)\.?\s.*$/gi;
const QUALITY_TAIL = /\s+(?:4k|hd|hq|mv|m\/v)\s*$/gi;
const LEADING_TRACK_NUM = /^\s*\d{1,3}[\s.-]+/;
const AUDIO_EXT = /\.(?:mp3|flac|m4a|wav|ogg|opus|aac|wma)$/i;
const TRAILING_DASH_CHAR = /[\s\-–—−]/;

const TOPIC_SUFFIX = /\s*-\s*Topic$/i;
const VEVO_SUFFIX = /\s*VEVO$/i;
const ARTIST_FEATURE_BRACKET = /\s*[,;]?\s*\((?:feat|ft)\.?\s[^()]*\)/gi;
const ARTIST_FEATURE_TAIL = /\s*[,;]?\s+(?:feat|ft)\.?\s.*$/gi;
const OFFICIAL_SUFFIX = /\s+(?:official|официальный)\s*$/gi;

function tidy(str) {
  return String(str || '').replace(/\s+/g, ' ').trim();
}

/**
 * Clean track title by removing bracketed noise, extensions, track numbers, and feature suffixes
 * Following plasma-lrc cleaning heuristics.
 */
export function cleanTrackTitle(title) {
  if (!title) return '';
  let cleaned = tidy(String(title).slice(0, MAX_META_LEN));
  cleaned = cleaned.replace(AUDIO_EXT, '');
  cleaned = cleaned.replace(LEADING_TRACK_NUM, '');
  cleaned = cleaned.replace(BRACKETED_NOISE, '');
  cleaned = cleaned.replace(CHAPTER_TAIL, '');
  cleaned = cleaned.replace(FEATURE_BRACKET, '');
  cleaned = cleaned.replace(FEATURE_TAIL, '');
  cleaned = tidy(cleaned);

  let end = cleaned.length;
  while (end > 0 && TRAILING_DASH_CHAR.test(cleaned[end - 1])) {
    end -= 1;
  }
  cleaned = cleaned.slice(0, end);

  cleaned = cleaned.replace(QUALITY_TAIL, '');
  return tidy(cleaned);
}

/**
 * Clean artist name by stripping VEVO, Topic, feature tags
 */
export function cleanTrackArtist(artist) {
  if (!artist) return '';
  let cleaned = tidy(String(artist).slice(0, MAX_META_LEN));
  cleaned = cleaned.replace(TOPIC_SUFFIX, '');
  cleaned = cleaned.replace(VEVO_SUFFIX, '');
  cleaned = cleaned.replace(ARTIST_FEATURE_BRACKET, '');
  cleaned = cleaned.replace(ARTIST_FEATURE_TAIL, '');
  cleaned = tidy(cleaned);
  cleaned = cleaned.replace(OFFICIAL_SUFFIX, '');
  return tidy(cleaned);
}

/**
 * Extract primary artist when multiple artists are credited (comma, slash, &, feat)
 */
export function extractPrimaryArtist(artist) {
  const cleaned = cleanTrackArtist(artist);
  if (!cleaned) return '';
  const parts = cleaned.split(/\s*[,;]\s*|\s+(?:feat\.?|ft\.?|featuring|vs\.?)\s+/i);
  return tidy(parts[0] || cleaned);
}

/**
 * Split "Artist - Title" format if artist is embedded in title
 */
export function splitTrackArtistAndTitle(artist, title) {
  let a = tidy(artist);
  let t = tidy(title);
  const match = t.match(/^(.+?)\s+[-–—−]\s+(.+)$/);
  if (match) {
    const left = tidy(match[1]);
    const right = tidy(match[2]);
    if (left && right) {
      if (!a || a.toLowerCase().includes(left.toLowerCase()) || left.toLowerCase().includes(a.toLowerCase())) {
        a = left;
        t = right;
      }
    }
  }
  return { artist: a, title: t };
}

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

async function fetchJsonSafe(url, { timeoutMs = FETCH_TIMEOUT_MS, fetchImpl = globalThis.fetch, deadline = 0 } = {}) {
  const remaining = deadline > 0 ? Math.min(timeoutMs, deadline - Date.now()) : timeoutMs;
  if (remaining <= 0) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), remaining);
  try {
    const res = await fetchImpl(url, {
      signal: controller.signal,
      redirect: 'error',
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json',
      },
    });
    if (!res.ok) {
      await res.body?.cancel?.().catch(() => {});
      return null;
    }
    const contentLength = parseInt(res.headers.get('content-length'), 10);
    if (Number.isFinite(contentLength) && contentLength > MAX_JSON_RESPONSE_BYTES) {
      await res.body?.cancel?.().catch(() => {});
      return null;
    }
    if (!res.body) {
      const text = await res.text();
      if (Buffer.byteLength(text, 'utf8') > MAX_JSON_RESPONSE_BYTES) return null;
      return JSON.parse(text);
    }
    const chunks = [];
    let totalBytes = 0;
    for await (const chunk of res.body) {
      totalBytes += chunk.length;
      if (totalBytes > MAX_JSON_RESPONSE_BYTES) {
        controller.abort();
        return null;
      }
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function scoreSearchMatch(cand, target) {
  if (!cand) return -1;
  const hasValidSynced = typeof cand.syncedLyrics === 'string' && cand.syncedLyrics.trim().length > 0 && Boolean(filterSyncedLrc(cand.syncedLyrics));
  const hasPlain = typeof cand.plainLyrics === 'string' && cand.plainLyrics.trim().length > 0;
  if (!hasValidSynced && !hasPlain) return -1;
  const candTitle = String(cand.trackName || cand.name || '').trim();
  const candArtist = String(cand.artistName || '').trim();
  const candDurMs = Number(cand.duration || 0) > 0 ? Math.round(Number(cand.duration) * 1000) : 0;

  if (target && !matchCandidate(target, candTitle, candArtist, candDurMs, 15000)) {
    return -1;
  }

  let score = 0;
  if (hasValidSynced) score += 50;
  if (hasPlain) score += 20;

  const targetDuration = target?.duration || 0;
  if (targetDuration && cand.duration) {
    const diff = Math.abs(cand.duration - targetDuration);
    if (diff <= 2) score += 35;
    else if (diff <= 5) score += 25;
    else if (diff <= 10) score += 15;
    else if (diff <= 20) score += 5;
    else score -= 10;
  }
  return score;
}

function candidateToResult(cand) {
  if (typeof cand?.syncedLyrics === 'string' && cand.syncedLyrics.trim()) {
    const lrc = filterSyncedLrc(cand.syncedLyrics);
    if (lrc) {
      const out = {
        synced: true,
        type: lrc.enhancedLyrics ? 'syllable' : 'line',
        lyrics: lrc.lyrics,
        source: 'lrclib',
      };
      if (lrc.enhancedLyrics) out.enhancedLyrics = lrc.enhancedLyrics;
      return out;
    }
  }
  if (typeof cand?.plainLyrics === 'string' && cand.plainLyrics.trim()) {
    return {
      synced: false,
      type: 'plain',
      lyrics: cand.plainLyrics.trim(),
      source: 'lrclib',
    };
  }
  return null;
}

/**
 * Fetch lyrics from LRCLIB using exact match first, followed by multi-tiered search fallback
 * with plasma-lrc cleaning heuristics.
 */
export async function fetchLrclibLyrics({ title, artist, album, duration }, opts = {}) {
  const rawTitle = tidy(title);
  const rawArtist = tidy(artist);
  if (!rawTitle) return null;

  const totalTimeout = Math.max(1000, Number(opts.timeoutMs) || FETCH_TIMEOUT_MS);
  const fetchOpts = {
    timeoutMs: totalTimeout,
    fetchImpl: opts.fetchImpl || globalThis.fetch,
    deadline: Date.now() + Math.max(totalTimeout, 6000),
  };
  const target = prepareTrackMeta({ title: rawTitle, artist: rawArtist, album, duration });

  const splitted = splitTrackArtistAndTitle(rawArtist, rawTitle);
  const baseTitle = splitted.title;
  const baseArtist = splitted.artist;

  const cleanedTitle = cleanTrackTitle(baseTitle);
  const cleanedArtist = cleanTrackArtist(baseArtist);
  const primaryArtist = extractPrimaryArtist(baseArtist);

  // 1. Try exact match (/api/get) with cleaned parameters
  const getParams = [];
  if (cleanedTitle && cleanedArtist) {
    getParams.push({ t: cleanedTitle, a: cleanedArtist });
  }
  if (cleanedTitle && primaryArtist && primaryArtist !== cleanedArtist) {
    getParams.push({ t: cleanedTitle, a: primaryArtist });
  }
  if (baseTitle !== cleanedTitle || baseArtist !== cleanedArtist) {
    getParams.push({ t: baseTitle, a: baseArtist });
  }

  let plainFallback = null;
  for (const { t, a } of getParams) {
    if (Date.now() >= fetchOpts.deadline) break;
    let url = `https://lrclib.net/api/get?track_name=${encodeURIComponent(t)}&artist_name=${encodeURIComponent(a)}`;
    if (duration && duration > 0) {
      url += `&duration=${Math.round(duration)}`;
    }
    const data = await fetchJsonSafe(url, fetchOpts);
    if (data) {
      const res = candidateToResult(data);
      if (res) {
        if (res.synced) return res;
        if (!plainFallback) plainFallback = res;
      }
    }
  }

  // 2. Multi-tier search fallback (/api/search)
  const searchQueries = [];

  // Tier 1: Search by clean title + clean artist
  if (cleanedTitle && cleanedArtist) {
    searchQueries.push(`track_name=${encodeURIComponent(cleanedTitle)}&artist_name=${encodeURIComponent(cleanedArtist)}`);
  }

  // Tier 2: Search by clean title + primary artist
  if (cleanedTitle && primaryArtist && primaryArtist !== cleanedArtist) {
    searchQueries.push(`track_name=${encodeURIComponent(cleanedTitle)}&artist_name=${encodeURIComponent(primaryArtist)}`);
  }

  // Tier 3: Search by clean title + full raw artist
  if (cleanedTitle && rawArtist && rawArtist !== cleanedArtist && rawArtist !== primaryArtist) {
    searchQueries.push(`track_name=${encodeURIComponent(cleanedTitle)}&artist_name=${encodeURIComponent(rawArtist)}`);
  }

  // Tier 4: Fuzzy query search ?q=cleanTitle primaryArtist
  if (cleanedTitle && primaryArtist) {
    searchQueries.push(`q=${encodeURIComponent(cleanedTitle + ' ' + primaryArtist)}`);
  }

  // Tier 5: Raw fallback query search ?q=rawTitle rawArtist
  if (baseTitle && baseArtist && (baseTitle !== cleanedTitle || baseArtist !== primaryArtist)) {
    searchQueries.push(`q=${encodeURIComponent(baseTitle + ' ' + baseArtist)}`);
  }

  let bestCandidate = null;
  let bestScore = -1;

  for (const queryStr of searchQueries) {
    if (Date.now() >= fetchOpts.deadline) break;
    const list = await fetchJsonSafe(`https://lrclib.net/api/search?${queryStr}`, fetchOpts);
    if (Array.isArray(list) && list.length > 0) {
      for (const item of list) {
        const score = scoreSearchMatch(item, target);
        if (score > bestScore) {
          bestScore = score;
          bestCandidate = item;
          // If we found a synced match with duration match <= 2s, it's virtually perfect
          if (score >= 85) {
            break;
          }
        }
      }
      if (bestCandidate && bestScore >= 70) {
        break;
      }
    }
  }

  if (bestCandidate) {
    const res = candidateToResult(bestCandidate);
    if (res && (res.synced || !plainFallback)) return res;
  }

  return plainFallback;
}

export async function searchLrclibCandidates({ title, artist }, opts = {}) {
  const rawTitle = tidy(title);
  const rawArtist = tidy(artist);
  if (!rawTitle) return [];

  const splitted = splitTrackArtistAndTitle(rawArtist, rawTitle);
  const cleanedTitle = cleanTrackTitle(splitted.title) || splitted.title;
  const primaryArtist = extractPrimaryArtist(splitted.artist);
  const q = `${cleanedTitle} ${primaryArtist}`.trim();
  if (!q) return [];

  const list = await fetchJsonSafe(`https://lrclib.net/api/search?q=${encodeURIComponent(q)}`, opts);
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list.slice(0, 10)) {
    const id = String(item?.id || '').trim();
    if (!/^\d+$/.test(id)) continue;
    if (!item.syncedLyrics && !item.plainLyrics) continue;
    out.push({
      id,
      providerId: 'lrclib',
      sourceName: 'LRCLIB',
      title: String(item.trackName || item.name || '').trim(),
      artist: String(item.artistName || '').trim(),
      durationSec: Number(item.duration || 0) > 0 ? Math.round(Number(item.duration)) : 0,
      syncType: item.syncedLyrics ? 'line' : 'plain',
    });
  }
  return out;
}

export async function fetchLrclibCandidate(candidateId, _meta, opts = {}) {
  const id = String(candidateId || '').trim();
  if (!/^\d+$/.test(id)) return null;
  const data = await fetchJsonSafe(`https://lrclib.net/api/get/${encodeURIComponent(id)}`, opts);
  if (!data) return null;
  return candidateToResult(data);
}

import { cleanTrackTitle, cleanTrackArtist, extractPrimaryArtist, splitTrackArtistAndTitle } from './lyrics/trackname.js';
import { parseTtml } from './lyrics/ttml.js';

const ORIGIN = 'https://lrc.red';
const MAX_RESPONSE_BYTES = 512 * 1024;
const ISRC_RE = /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/i;
const inFlight = new Map();

const MAX_META_LEN = 512;

function normalized(value) {
  return String(value || '').slice(0, MAX_META_LEN).normalize('NFKC').toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function titleKey(title) {
  return normalized(cleanTrackTitle(title).replace(/\([^()]*remaster[^()]*\)|\[[^[\]]*remaster[^[\]]*\]/gi, ''));
}

function versionKey(title) {
  return [...new Set((String(title).toLowerCase().match(/\b(?:live|acoustic|remix|instrumental|karaoke|demo|sped|slowed)\b/g) || []))].sort().join(',');
}

function scoreMatch(hit, target) {
  if (!hit || !/^[A-Z]{2}[A-Z0-9]{3}\d{7}$/i.test(hit.isrc || '')) return -1;
  if (titleKey(hit.title) !== titleKey(target.title) || versionKey(hit.title) !== versionKey(target.title)) return -1;
  const artist = normalized(cleanTrackArtist(hit.artist));
  if (!artist || ![cleanTrackArtist(target.artist), extractPrimaryArtist(target.artist)].some(a => normalized(a) === artist)) return -1;
  const difference = Math.abs(Number(hit.duration) - Number(target.duration));
  if (target.duration > 0 && (!Number.isFinite(difference) || difference > 5)) return -1;
  return (normalized(hit.album) === normalized(target.album) ? 10 : 0) + (target.duration > 0 ? 5 - difference : 0);
}

// Enhanced LRC may contain word timestamps. Keep only the line timestamps.
export function normalizeLineLrc(text) {
  if (typeof text !== 'string') return null;
  const lyrics = text.replace(/^\uFEFF/, '').replace(/<\d+:\d{2}(?:[.:]\d{1,3})?>/g, '').trim();
  const hasTimedText = lyrics.split(/\r?\n/).some(raw => {
    const line = raw.trim();
    const prefix = line.match(/^(?:\[\d+:\d{2}(?:[.:]\d{1,3})?\])+/)?.[0];
    return prefix && line.slice(prefix.length).trim() &&
      [...prefix.matchAll(/\[\d+:(\d{2})(?:[.:]\d{1,3})?\]/g)].some(match => Number(match[1]) < 60);
  });
  if (!hasTimedText) return null;
  return lyrics;
}

// Preserves inline `<mm:ss.xx>` word timestamps when present in enhanced LRC.
export function normalizeEnhancedLrc(text) {
  if (typeof text !== 'string') return null;
  const cleaned = text.replace(/^\uFEFF/, '').trim();
  if (!/<\d+:\d{2}(?:[.:]\d{1,3})?>/.test(cleaned)) return null;
  return normalizeLineLrc(cleaned) ? cleaned : null;
}

async function readResponse(url, accept, { fetchImpl, timeoutMs, userAgent }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      signal: controller.signal,
      redirect: 'error',
      headers: { 'User-Agent': userAgent, Accept: accept },
    });
    if (!response.ok) { await response.body?.cancel(); return null; }
    if (Number(response.headers.get('content-length')) > MAX_RESPONSE_BYTES) {
      await response.body?.cancel();
      return null;
    }
    if (!response.body) return null;
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > MAX_RESPONSE_BYTES) { controller.abort(); return null; }
      chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks).toString('utf8');
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function resolveSameOriginUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  try {
    const resolved = new URL(rawUrl.trim(), ORIGIN);
    return resolved.origin === ORIGIN ? resolved.toString() : null;
  } catch {
    return null;
  }
}

async function fetchIsrcLyrics(isrc, files, target, options) {
  const durationMs = Number(target?.duration || 0) > 0 ? Math.round(target.duration * 1000) : 0;
  // 1. Prefer TTML when search response advertises a TTML file (full syllable timings + backing vocals).
  const ttmlUrl = resolveSameOriginUrl(files?.ttml);
  if (ttmlUrl) {
    const ttmlText = await readResponse(ttmlUrl, 'application/xml, text/xml, text/plain', options);
    if (ttmlText) {
      const parsed = parseTtml(ttmlText, durationMs);
      if (parsed) {
        return { ...parsed, source: 'lrc.red' };
      }
    }
  }

  // 2. Fallback to LRC / Enhanced LRC
  const lrcUrl = resolveSameOriginUrl(files?.lrc) || `${ORIGIN}/s/${isrc.toUpperCase()}.lrc`;
  const text = await readResponse(lrcUrl, 'text/plain', options);
  if (text === null) return null; // Do not retry other candidates during an outage/rate limit.
  const lyrics = normalizeLineLrc(text);
  if (lyrics) {
    const enhancedLyrics = normalizeEnhancedLrc(text);
    const out = { synced: true, type: 'line', lyrics, source: 'lrc.red' };
    if (enhancedLyrics) out.enhancedLyrics = enhancedLyrics;
    return out;
  }
  return undefined;
}

async function lookup(target, options) {
  const query = new URLSearchParams({ q: `${target.title} ${target.artist}` });
  const raw = await readResponse(`${ORIGIN}/search.json?${query}`, 'application/json', options);
  if (!raw) return null;
  let data;
  try { data = JSON.parse(raw); } catch { return null; }
  if (!Array.isArray(data?.hits)) return null;
  const matches = data.hits.slice(0, 50).map(hit => ({ hit, score: scoreMatch(hit, target) }))
    .filter(item => item.score >= 0).sort((a, b) => b.score - a.score);
  for (const { hit } of matches.slice(0, 3)) {
    const res = await fetchIsrcLyrics(hit.isrc, hit.files, target, options);
    if (res === null) return null;
    if (res) return res;
  }
  return null;
}

function getContactUserAgent() {
  const contact = (process.env.LRC_RED_CONTACT_EMAIL || '').trim();
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(contact)) return null;
  return {
    contact,
    userAgent: `TuneCloud/0.1.0 (https://github.com/skippingclass/TuneCloud; contact: ${contact})`,
  };
}

export async function fetchLrcRedLyrics(metadata, { fetchImpl = globalThis.fetch, timeoutMs = 4000 } = {}) {
  const { title, artist } = splitTrackArtistAndTitle(metadata.artist, metadata.title);
  if (!title || !artist) return null;
  const ua = getContactUserAgent();
  if (!ua) return null;
  const target = { ...metadata, title, artist };
  const key = JSON.stringify([target, ua.contact]);
  if (inFlight.has(key)) return inFlight.get(key);
  if (inFlight.size >= 100) return null;
  const request = lookup(target, {
    fetchImpl, timeoutMs,
    userAgent: ua.userAgent,
  });
  inFlight.set(key, request);
  try { return await request; } finally { inFlight.delete(key); }
}

export async function searchLrcRedCandidates(metadata, { fetchImpl = globalThis.fetch, timeoutMs = 5000 } = {}) {
  const ua = getContactUserAgent();
  if (!ua) return [];
  const { title, artist } = splitTrackArtistAndTitle(metadata?.artist, metadata?.title);
  const q = `${cleanTrackTitle(title)} ${extractPrimaryArtist(artist)}`.trim();
  if (!q) return [];
  const raw = await readResponse(`${ORIGIN}/search.json?${new URLSearchParams({ q })}`, 'application/json', {
    fetchImpl, timeoutMs, userAgent: ua.userAgent,
  });
  if (!raw) return [];
  let data;
  try { data = JSON.parse(raw); } catch { return []; }
  if (!Array.isArray(data?.hits)) return [];
  const out = [];
  for (const hit of data.hits.slice(0, 10)) {
    const isrc = String(hit?.isrc || '').trim().toUpperCase();
    if (!ISRC_RE.test(isrc)) continue;
    const hasTtml = Boolean(hit?.files?.ttml);
    out.push({
      id: isrc,
      providerId: 'lrc.red',
      sourceName: 'lrc.red',
      title: String(hit?.title || hit?.name || '').trim(),
      artist: String(hit?.artist || hit?.artistName || '').trim(),
      durationSec: Number(hit?.duration || 0) > 0 ? Math.round(Number(hit.duration)) : 0,
      syncType: hasTtml ? 'word' : 'line',
    });
  }
  return out;
}

export async function fetchLrcRedCandidate(candidateId, metadata, { fetchImpl = globalThis.fetch, timeoutMs = 5000 } = {}) {
  const ua = getContactUserAgent();
  if (!ua) return null;
  const isrc = String(candidateId || '').trim().toUpperCase();
  if (!ISRC_RE.test(isrc)) return null;
  const opts = { fetchImpl, timeoutMs, userAgent: ua.userAgent };
  // Try TTML directly first, then LRC fallback
  const ttmlText = await readResponse(`${ORIGIN}/s/${isrc}.ttml`, 'application/xml, text/xml, text/plain', opts);
  if (ttmlText) {
    const durationMs = Number(metadata?.duration || 0) > 0 ? Math.round(metadata.duration * 1000) : 0;
    const parsed = parseTtml(ttmlText, durationMs);
    if (parsed) return { ...parsed, source: 'lrc.red' };
  }
  const res = await fetchIsrcLyrics(isrc, null, metadata, opts);
  return res || null;
}

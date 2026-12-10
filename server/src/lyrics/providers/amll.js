// Ported from plasma_lrc/src/providers/amllprovider.cpp (AMLL TTML DB)
import { fetchJsonSafe, fetchTextSafe } from '../limits.js';
import { matchCandidate, prepareTrackMeta } from '../trackmatch.js';
import { parseTtml } from '../ttml.js';

const DEFAULT_BASE = 'https://api.amll.dev';

function extractAmllArtists(item) {
  const raw = item?.artists;
  if (Array.isArray(raw)) {
    return raw.map((a) => (typeof a === 'string' ? a : a?.name || '')).map((s) => String(s).trim()).filter(Boolean);
  }
  if (typeof item?.artist === 'string' && item.artist.trim()) return [item.artist.trim()];
  if (typeof item?.artistName === 'string' && item.artistName.trim()) return [item.artistName.trim()];
  return [];
}

function extractAmllTitle(item) {
  return String(item?.title || item?.name || item?.musicName || '').trim();
}

function extractAmllDurationMs(item) {
  const msVal = Number(item?.durationMs || 0);
  if (Number.isFinite(msVal) && msVal > 0) return Math.round(msVal);
  const d = Number(item?.duration || 0);
  if (!Number.isFinite(d) || d <= 0) return 0;
  return d > 3600 ? Math.round(d) : Math.round(d * 1000);
}

async function fetchAmllTtml(queryParam, durationMs, opts = {}) {
  const base = (opts.apiBase || DEFAULT_BASE).replace(/\/+$/, '');
  const res = await fetchTextSafe(`${base}/v1/lyrics/get?${queryParam}`, opts);
  if (!res || !res.ok || !res.text) return null;

  let ttmlContent = '';
  try {
    const json = JSON.parse(res.text);
    if (typeof json?.data?.lyrics === 'string') {
      ttmlContent = json.data.lyrics;
    }
  } catch {
    if (/<(?:[\w-]+:)?tt\b/i.test(res.text)) {
      ttmlContent = res.text;
    }
  }
  if (!ttmlContent.trim()) return null;

  const parsed = parseTtml(ttmlContent, durationMs);
  if (!parsed) return null;
  return { ...parsed, source: 'amll' };
}

async function searchAmllItems(target, opts = {}) {
  if (!target.title) return [];
  const base = (opts.apiBase || DEFAULT_BASE).replace(/\/+$/, '');
  const qs = new URLSearchParams({ musicName: target.title });
  if (target.artist) qs.set('artistName', target.artist);
  const data = await fetchJsonSafe(`${base}/v1/lyrics/search?${qs}`, opts);
  return Array.isArray(data?.data?.items) ? data.data.items : [];
}

export async function fetchAmllLyrics(meta, opts = {}) {
  const target = prepareTrackMeta(meta);
  const baseTimeout = Math.max(500, Number(opts.timeoutMs) || 5000);
  const deadline = Date.now() + Math.max(baseTimeout, 4500) * 2;
  const remainingOpts = () => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return null;
    return { ...opts, timeoutMs: Math.min(baseTimeout, remaining) };
  };

  const searchOpts = remainingOpts();
  if (!searchOpts) return null;
  const items = await searchAmllItems(target, searchOpts);
  for (const item of items.slice(0, 5)) {
    const fetchOpts = remainingOpts();
    if (!fetchOpts) break;
    const idVal = Number(item?.id || 0);
    const filename = String(item?.filename || '').trim();
    if (!(idVal > 0) && !filename) continue;
    const title = extractAmllTitle(item);
    const artists = extractAmllArtists(item);
    const durMs = extractAmllDurationMs(item);
    if (matchCandidate(target, title, artists, durMs, 5000)) {
      const param = idVal > 0
        ? new URLSearchParams({ id: String(idVal) })
        : new URLSearchParams({ filename });
      const res = await fetchAmllTtml(param, target.durationMs, fetchOpts);
      if (res) return res;
    }
  }
  return null;
}

export async function searchAmllCandidates(meta, opts = {}) {
  const target = prepareTrackMeta(meta);
  const items = await searchAmllItems(target, opts);
  const out = [];
  for (const item of items.slice(0, 10)) {
    const idVal = Number(item?.id || 0);
    const filename = String(item?.filename || '').trim();
    if (!(idVal > 0) && !filename) continue;
    const candId = idVal > 0 ? `id:${idVal}` : `file:${filename}`;
    const durMs = extractAmllDurationMs(item);
    out.push({
      id: candId,
      providerId: 'amll',
      sourceName: 'AMLL',
      title: extractAmllTitle(item) || filename,
      artist: extractAmllArtists(item).join(', '),
      durationSec: durMs > 0 ? Math.round(durMs / 1000) : 0,
      syncType: 'word',
    });
  }
  return out;
}

export async function fetchAmllCandidate(candidateId, meta, opts = {}) {
  const raw = String(candidateId || '');
  const durationMs = Number(meta?.duration || 0) > 0 ? Math.round(meta.duration * 1000) : 0;
  if (raw.startsWith('id:')) {
    const idStr = raw.slice(3);
    if (!/^\d+$/.test(idStr)) return null;
    return fetchAmllTtml(new URLSearchParams({ id: idStr }), durationMs, opts);
  }
  if (raw.startsWith('file:')) {
    const filename = raw.slice(5).trim();
    if (!filename || filename.includes('..') || filename.includes('/') || filename.includes('\\')) return null;
    return fetchAmllTtml(new URLSearchParams({ filename }), durationMs, opts);
  }
  return null;
}

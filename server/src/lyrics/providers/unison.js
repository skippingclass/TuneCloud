// Ported from plasma_lrc/src/providers/unisonprovider.cpp
import { fetchJsonSafe } from '../limits.js';
import { filterSyncedLrc } from '../lrc.js';
import { matchCandidate, prepareTrackMeta, validateExactLookupMetadata } from '../trackmatch.js';
import { parseTtml } from '../ttml.js';

const DEFAULT_BASE = 'https://unison.boidu.dev';

function extractDurationMs(obj) {
  if (!obj || typeof obj !== 'object') return 0;
  if (obj.durationMs !== undefined) {
    const n = Number(obj.durationMs);
    if (Number.isFinite(n) && n > 0) return Math.round(n);
  }
  if (obj.duration !== undefined) {
    const d = Number(obj.duration);
    if (Number.isFinite(d) && d > 0) return d > 3600 ? Math.round(d) : Math.round(d * 1000);
  }
  return 0;
}

function parseUnisonPayload(dataObj, durationMs) {
  if (!dataObj || typeof dataObj !== 'object') return null;
  const text = typeof dataObj.lyrics === 'string' ? dataObj.lyrics : '';
  const format = String(dataObj.format || '').toLowerCase();
  if (!text.trim()) return null;

  let parsed = null;
  if (format === 'ttml' || /<(?:[\w-]+:)?tt\b/i.test(text)) {
    parsed = parseTtml(text, durationMs);
  }
  if (!parsed) {
    const lrc = filterSyncedLrc(text);
    if (lrc) {
      parsed = { synced: true, type: lrc.enhancedLyrics ? 'syllable' : 'line', lyrics: lrc.lyrics };
      if (lrc.enhancedLyrics) parsed.enhancedLyrics = lrc.enhancedLyrics;
    }
  }
  if (!parsed) return null;

  const out = { ...parsed, source: 'unison' };
  const submitter = dataObj.submitter;
  if (submitter && typeof submitter.displayName === 'string' && submitter.displayName.trim()) {
    const keyId = typeof submitter.keyId === 'string' ? submitter.keyId.trim() : '';
    out.attribution = {
      provider: 'unison',
      uploader: {
        username: submitter.displayName.trim().slice(0, 120),
        ...(keyId && /^[a-zA-Z0-9_-]+$/.test(keyId) ? { url: `https://unison.boidu.dev/curator/${keyId}` } : {}),
      },
    };
  }
  return out;
}

export async function fetchUnisonLyrics(meta, opts = {}) {
  const target = prepareTrackMeta(meta);
  if (!target.title) return null;
  const base = (opts.apiBase || DEFAULT_BASE).replace(/\/+$/, '');
  const baseTimeout = Math.max(500, Number(opts.timeoutMs) || 5000);
  const deadline = Date.now() + Math.max(baseTimeout, 4500) * 2;
  const remainingOpts = () => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return null;
    return { ...opts, timeoutMs: Math.min(baseTimeout, remaining) };
  };

  // 1. Direct lookup
  const directOpts = remainingOpts();
  if (!directOpts) return null;
  const directQs = new URLSearchParams({ song: target.title, artist: target.artist });
  const direct = await fetchJsonSafe(`${base}/lyrics?${directQs}`, directOpts);
  const directObj = direct?.data && typeof direct.data === 'object' ? direct.data : null;
  if (directObj && validateExactLookupMetadata(target, directObj.song, directObj.artist, extractDurationMs(directObj))) {
    const parsed = parseUnisonPayload(directObj, target.durationMs);
    if (parsed) return parsed;
  }

  // 2. Search fallback
  const searchOpts = remainingOpts();
  if (!searchOpts) return null;
  const kw = `${target.artist} ${target.title}`.trim();
  const search = await fetchJsonSafe(`${base}/lyrics/search?${new URLSearchParams({ q: kw })}`, searchOpts);
  const list = Array.isArray(search?.data) ? search.data : (Array.isArray(search) ? search : []);
  for (const item of list.slice(0, 5)) {
    const detailOpts = remainingOpts();
    if (!detailOpts) break;
    const idStr = String(item?.id || '').trim();
    if (!idStr || !/^[a-zA-Z0-9_-]+$/.test(idStr)) continue;
    if (matchCandidate(target, item.song, item.artist, extractDurationMs(item))) {
      const detail = await fetchJsonSafe(`${base}/lyrics/${encodeURIComponent(idStr)}`, detailOpts);
      const detailObj = detail?.data && typeof detail.data === 'object' ? detail.data : null;
      if (detailObj && validateExactLookupMetadata(target, detailObj.song, detailObj.artist, extractDurationMs(detailObj))) {
        const parsed = parseUnisonPayload(detailObj, target.durationMs);
        if (parsed) return parsed;
      }
    }
  }
  return null;
}

export async function searchUnisonCandidates(meta, opts = {}) {
  const target = prepareTrackMeta(meta);
  const kw = `${target.artist} ${target.title}`.trim();
  if (!kw) return [];
  const base = (opts.apiBase || DEFAULT_BASE).replace(/\/+$/, '');
  const search = await fetchJsonSafe(`${base}/lyrics/search?${new URLSearchParams({ q: kw })}`, opts);
  const list = Array.isArray(search?.data) ? search.data : (Array.isArray(search) ? search : []);
  const out = [];
  for (const item of list.slice(0, 10)) {
    const id = String(item?.id || '').trim();
    if (!id || !/^[a-zA-Z0-9_-]+$/.test(id)) continue;
    const durMs = extractDurationMs(item);
    const fmt = String(item?.format || '').toLowerCase();
    out.push({
      id,
      providerId: 'unison',
      sourceName: 'Unison',
      title: String(item?.song || '').trim(),
      artist: String(item?.artist || '').trim(),
      durationSec: durMs > 0 ? Math.round(durMs / 1000) : 0,
      syncType: fmt === 'ttml' ? 'word' : 'line',
    });
  }
  return out;
}

export async function fetchUnisonCandidate(candidateId, meta, opts = {}) {
  const id = String(candidateId || '').trim();
  if (!id || !/^[a-zA-Z0-9_-]+$/.test(id)) return null;
  const base = (opts.apiBase || DEFAULT_BASE).replace(/\/+$/, '');
  const detail = await fetchJsonSafe(`${base}/lyrics/${encodeURIComponent(id)}`, opts);
  const detailObj = detail?.data && typeof detail.data === 'object' ? detail.data : null;
  const durationMs = Number(meta?.duration || 0) > 0 ? Math.round(meta.duration * 1000) : 0;
  return parseUnisonPayload(detailObj, durationMs);
}

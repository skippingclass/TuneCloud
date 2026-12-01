// Ported from plasma_lrc/src/providers/kugouprovider.cpp
import { parseKrc } from '../krc.js';
import { fetchJsonSafe } from '../limits.js';
import { filterSyncedLrc } from '../lrc.js';
import { matchCandidate, prepareTrackMeta } from '../trackmatch.js';

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Linux; Android 10) Kugou',
};

async function downloadKugouLyric(idStr, accesskey, durationMs, opts = {}) {
  if (!/^[a-zA-Z0-9_-]+$/.test(idStr) || !/^[a-zA-Z0-9_-]+$/.test(accesskey)) return null;
  const base = opts.apiBase ? opts.apiBase.replace(/\/+$/, '') : '';
  const downloadBase = base ? `${base}/download` : 'https://lyrics.kugou.com/download';

  const makeUrl = (fmt) => {
    const qs = new URLSearchParams({
      ver: '1',
      client: 'pc',
      id: idStr,
      accesskey,
      fmt,
      charset: 'utf8',
    });
    return `${downloadBase}?${qs}`;
  };

  // 1. Try KRC (syllable/word synced)
  const krcJson = await fetchJsonSafe(makeUrl('krc'), { ...opts, headers: HEADERS });
  if (typeof krcJson?.content === 'string' && krcJson.content.trim()) {
    const parsed = parseKrc(krcJson.content, durationMs);
    if (parsed) return { ...parsed, source: 'kugou' };
  }

  // 2. Fallback to LRC
  const lrcJson = await fetchJsonSafe(makeUrl('lrc'), { ...opts, headers: HEADERS });
  if (typeof lrcJson?.content === 'string' && lrcJson.content.trim()) {
    const decoded = Buffer.from(lrcJson.content, 'base64').toString('utf8');
    const lrc = filterSyncedLrc(decoded);
    if (lrc) {
      const out = { synced: true, type: lrc.enhancedLyrics ? 'syllable' : 'line', lyrics: lrc.lyrics, source: 'kugou' };
      if (lrc.enhancedLyrics) out.enhancedLyrics = lrc.enhancedLyrics;
      return out;
    }
  }
  return null;
}

async function searchKugouSongs(target, limit, opts = {}) {
  const kw = `${target.artist} ${target.title}`.trim();
  if (!kw) return [];
  const base = opts.apiBase ? opts.apiBase.replace(/\/+$/, '') : '';
  const urlBase = base ? `${base}/api/v3/search/song` : 'https://mobileservice.kugou.com/api/v3/search/song';
  const qs = new URLSearchParams({
    format: 'json',
    keyword: kw,
    page: '1',
    pagesize: String(limit),
  });
  const data = await fetchJsonSafe(`${urlBase}?${qs}`, { ...opts, headers: HEADERS });
  return Array.isArray(data?.data?.info) ? data.data.info : [];
}

async function searchKugouLyricCandidates(kw, durationMs, hash, opts = {}) {
  const base = opts.apiBase ? opts.apiBase.replace(/\/+$/, '') : '';
  const urlBase = base ? `${base}/search` : 'https://krcs.kugou.com/search';
  const qs = new URLSearchParams({
    ver: '1',
    man: 'yes',
    client: 'mobi',
    keyword: kw,
    duration: String(Math.max(0, Math.round(durationMs))),
  });
  if (hash) qs.set('hash', hash);
  const data = await fetchJsonSafe(`${urlBase}?${qs}`, { ...opts, headers: HEADERS });
  return Array.isArray(data?.candidates) ? data.candidates : [];
}

export async function fetchKugouLyrics(meta, opts = {}) {
  const target = prepareTrackMeta(meta);
  const songs = await searchKugouSongs(target, 8, opts);
  const kw = `${target.artist} ${target.title}`.trim();

  for (const song of songs) {
    const hash = String(song?.hash || '').trim();
    if (!hash) continue;
    const songname = String(song?.songname || '');
    const singername = String(song?.singername || '');
    const durSec = Number(song?.duration || 0) || 0;
    const durMs = durSec > 0 ? durSec * 1000 : 0;

    if (matchCandidate(target, songname, singername, durMs, 4000)) {
      const candidates = await searchKugouLyricCandidates(kw, durMs || target.durationMs, hash, opts);
      for (const cand of candidates.slice(0, 2)) {
        const idStr = String(cand?.id || '').trim();
        const accesskey = String(cand?.accesskey || '').trim();
        if (!idStr || !accesskey) continue;
        const res = await downloadKugouLyric(idStr, accesskey, target.durationMs, opts);
        if (res) return res;
      }
      break;
    }
  }
  return null;
}

export async function searchKugouCandidates(meta, opts = {}) {
  const target = prepareTrackMeta(meta);
  const kw = `${target.artist} ${target.title}`.trim();
  if (!kw) return [];
  const candidates = await searchKugouLyricCandidates(kw, target.durationMs, '', opts);
  const out = [];
  for (const cand of candidates.slice(0, 10)) {
    const idStr = String(cand?.id || '').trim();
    const accesskey = String(cand?.accesskey || '').trim();
    if (!/^[a-zA-Z0-9_-]+$/.test(idStr) || !/^[a-zA-Z0-9_-]+$/.test(accesskey)) continue;
    const durMs = Number(cand?.duration || 0) || 0;
    out.push({
      id: `${idStr}:${accesskey}`,
      providerId: 'kugou',
      sourceName: 'KuGou',
      title: String(cand?.song || target.title).trim(),
      artist: String(cand?.singer || target.artist).trim(),
      durationSec: durMs > 0 ? Math.round(durMs / 1000) : 0,
      syncType: 'word',
    });
  }
  return out;
}

export async function fetchKugouCandidate(candidateId, meta, opts = {}) {
  const [idStr, accesskey] = String(candidateId || '').split(':');
  if (!idStr || !accesskey) return null;
  const durationMs = Number(meta?.duration || 0) > 0 ? Math.round(meta.duration * 1000) : 0;
  return downloadKugouLyric(idStr, accesskey, durationMs, opts);
}

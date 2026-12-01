// Ported from plasma_lrc/src/providers/neteaseprovider.cpp
import { fetchJsonSafe } from '../limits.js';
import { filterSyncedLrc } from '../lrc.js';
import { matchCandidate, prepareTrackMeta } from '../trackmatch.js';
import { parseYrc } from '../yrc.js';

const DEFAULT_BASE = 'https://music.163.com';
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) NetEase',
  Referer: 'https://music.163.com',
};

function extractArtists(song) {
  const arr = Array.isArray(song?.ar) && song.ar.length > 0
    ? song.ar
    : Array.isArray(song?.artists) ? song.artists : [];
  const names = arr.map((a) => String(a?.name || '').trim()).filter(Boolean);
  if (names.length === 0 && typeof song?.artist === 'string' && song.artist.trim()) {
    names.push(song.artist.trim());
  }
  return names;
}

async function fetchSongLyricsById(songId, durationMs, opts = {}) {
  const idStr = String(songId || '').trim();
  if (!/^\d+$/.test(idStr)) return null;
  const base = (opts.apiBase || DEFAULT_BASE).replace(/\/+$/, '');
  const url = `${base}/api/song/lyric?os=pc&id=${encodeURIComponent(idStr)}&lv=-1&kv=-1&tv=-1&rv=-1&yv=-1`;
  const data = await fetchJsonSafe(url, { ...opts, headers: HEADERS });
  if (!data || typeof data !== 'object') return null;

  const yrcText = typeof data?.yrc?.lyric === 'string' ? data.yrc.lyric : '';
  if (yrcText.trim()) {
    const parsed = parseYrc(yrcText, durationMs);
    if (parsed) {
      return { ...parsed, source: 'netease' };
    }
  }

  const lrcText = typeof data?.lrc?.lyric === 'string' ? data.lrc.lyric : '';
  if (lrcText.trim()) {
    const lrc = filterSyncedLrc(lrcText);
    if (lrc) {
      const out = { synced: true, type: lrc.enhancedLyrics ? 'syllable' : 'line', lyrics: lrc.lyrics, source: 'netease' };
      if (lrc.enhancedLyrics) out.enhancedLyrics = lrc.enhancedLyrics;
      return out;
    }
  }
  return null;
}

async function searchSongs(meta, limit, opts = {}) {
  const target = prepareTrackMeta(meta);
  const kw = `${target.artist} ${target.title}`.trim();
  if (!kw) return { target, songs: [] };
  const base = (opts.apiBase || DEFAULT_BASE).replace(/\/+$/, '');
  const qs = new URLSearchParams({ s: kw, type: '1', offset: '0', limit: String(limit) });
  const data = await fetchJsonSafe(`${base}/api/cloudsearch/pc?${qs}`, { ...opts, headers: HEADERS });
  const songs = Array.isArray(data?.result?.songs) ? data.result.songs : [];
  return { target, songs };
}

export async function fetchNeteaseLyrics(meta, opts = {}) {
  const { target, songs } = await searchSongs(meta, 8, opts);
  for (const song of songs) {
    const songId = String(song?.id || '').trim();
    if (!/^\d+$/.test(songId) || songId === '0') continue;
    const name = String(song?.name || '');
    const dt = Number(song?.dt || 0) || 0;
    const artists = extractArtists(song);
    if (matchCandidate(target, name, artists, dt, 4000)) {
      const res = await fetchSongLyricsById(songId, target.durationMs, opts);
      if (res) return res;
    }
  }
  return null;
}

export async function searchNeteaseCandidates(meta, opts = {}) {
  const { songs } = await searchSongs(meta, 10, opts);
  const out = [];
  for (const song of songs) {
    const id = String(song?.id || '').trim();
    if (!/^\d+$/.test(id) || id === '0') continue;
    const artists = extractArtists(song);
    const dt = Number(song?.dt || 0) || 0;
    out.push({
      id,
      providerId: 'netease',
      sourceName: 'NetEase',
      title: String(song?.name || '').trim(),
      artist: artists.join(', '),
      durationSec: dt > 0 ? Math.round(dt / 1000) : 0,
      syncType: 'word',
    });
  }
  return out;
}

export async function fetchNeteaseCandidate(candidateId, meta, opts = {}) {
  const durationMs = Number(meta?.duration || 0) > 0 ? Math.round(meta.duration * 1000) : 0;
  return fetchSongLyricsById(candidateId, durationMs, opts);
}

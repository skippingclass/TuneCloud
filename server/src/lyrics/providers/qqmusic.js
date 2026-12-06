// Ported from plasma_lrc/src/providers/qqmusicprovider.cpp
import { fetchJsonSafe } from '../limits.js';
import { filterSyncedLrc } from '../lrc.js';
import { parseQrc } from '../qrc.js';
import { matchCandidate, prepareTrackMeta } from '../trackmatch.js';
import { decodeXmlEntities } from '../ttml.js';

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) QQMusic',
  Referer: 'https://y.qq.com/',
};

function extractSingers(song) {
  const arr = Array.isArray(song?.singer) ? song.singer : [];
  const names = arr.map((s) => String(s?.name || s?.title || '').trim()).filter(Boolean);
  if (names.length === 0 && typeof song?.singer_name === 'string' && song.singer_name.trim()) {
    names.push(song.singer_name.trim());
  }
  return names;
}

async function searchQqSongs(target, limit, opts = {}) {
  const kw = `${target.artist} ${target.title}`.trim();
  if (!kw) return [];
  const base = opts.apiBase ? opts.apiBase.replace(/\/+$/, '') : '';
  const url = base ? `${base}/cgi-bin/musicu.fcg` : 'https://u.y.qq.com/cgi-bin/musicu.fcg';
  const payload = JSON.stringify({
    req_1: {
      module: 'music.search.SearchCgiService',
      method: 'DoSearchForQQMusicDesktop',
      param: {
        num_per_page: limit,
        page_num: 1,
        query: kw,
        search_type: 0,
      },
    },
  });
  const data = await fetchJsonSafe(url, {
    ...opts,
    method: 'POST',
    body: payload,
    headers: { ...HEADERS, 'Content-Type': 'application/json' },
  });
  return Array.isArray(data?.req_1?.data?.body?.song?.list) ? data.req_1.data.body.song.list : [];
}

async function fetchQqLyricsByMid(songMid, durationMs, opts = {}) {
  const mid = String(songMid || '').trim();
  if (!/^[a-zA-Z0-9]+$/.test(mid)) return null;
  const base = opts.apiBase ? opts.apiBase.replace(/\/+$/, '') : '';

  // 1. Try QRC (encrypted word-synced format)
  const qrcUrl = base ? `${base}/cgi-bin/musicu.fcg` : 'https://u.y.qq.com/cgi-bin/musicu.fcg';
  const qrcPayload = JSON.stringify({
    comm: { ct: '19', cv: '1873', uin: '0' },
    req: {
      module: 'music.musichallSong.PlayLyricInfo',
      method: 'GetPlayLyricInfo',
      param: {
        songMID: mid,
        qrc: 1,
        qrc_t: 0,
        trans: 1,
        roma: 1,
        crypt: 1,
      },
    },
  });
  const qrcData = await fetchJsonSafe(qrcUrl, {
    ...opts,
    method: 'POST',
    body: qrcPayload,
    headers: { ...HEADERS, 'Content-Type': 'application/json' },
  });
  const rawQrc = typeof qrcData?.req?.data?.lyric === 'string' ? qrcData.req.data.lyric : '';
  if (rawQrc.trim()) {
    const parsed = parseQrc(rawQrc, durationMs);
    if (parsed) return { ...parsed, source: 'qqmusic' };
  }

  // 2. Fallback to standard LRC endpoint
  const lrcBase = base ? `${base}/lyric/fcgi-bin/fcg_query_lyric_new.fcg` : 'https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg';
  const qs = new URLSearchParams({ songmid: mid, format: 'json', nobase64: '1' });
  const lrcData = await fetchJsonSafe(`${lrcBase}?${qs}`, { ...opts, headers: HEADERS });
  let lrcStr = typeof lrcData?.lyric === 'string' ? lrcData.lyric : '';
  if (lrcStr && !lrcStr.trim().startsWith('[')) {
    try {
      const decoded = Buffer.from(lrcStr, 'base64').toString('utf8');
      if (decoded.trim()) lrcStr = decoded;
    } catch {}
  }
  if (lrcStr.trim()) {
    const lrc = filterSyncedLrc(decodeXmlEntities(lrcStr));
    if (lrc) {
      const out = { synced: true, type: lrc.enhancedLyrics ? 'syllable' : 'line', lyrics: lrc.lyrics, source: 'qqmusic' };
      if (lrc.enhancedLyrics) out.enhancedLyrics = lrc.enhancedLyrics;
      return out;
    }
  }
  return null;
}

export async function fetchQqMusicLyrics(meta, opts = {}) {
  const target = prepareTrackMeta(meta);
  const songs = await searchQqSongs(target, 8, opts);
  for (const song of songs) {
    const mid = String(song?.mid || '').trim();
    if (!mid) continue;
    const name = String(song?.name || song?.title || '');
    const interval = Number(song?.interval || 0) || 0;
    const singers = extractSingers(song);
    if (matchCandidate(target, name, singers, interval * 1000, 4000)) {
      const res = await fetchQqLyricsByMid(mid, target.durationMs, opts);
      if (res) return res;
    }
  }
  return null;
}

export async function searchQqMusicCandidates(meta, opts = {}) {
  const target = prepareTrackMeta(meta);
  const songs = await searchQqSongs(target, 10, opts);
  const out = [];
  for (const song of songs) {
    const mid = String(song?.mid || '').trim();
    if (!/^[a-zA-Z0-9]+$/.test(mid)) continue;
    const singers = extractSingers(song);
    const interval = Number(song?.interval || 0) || 0;
    out.push({
      id: mid,
      providerId: 'qqmusic',
      sourceName: 'QQ Music',
      title: String(song?.name || song?.title || '').trim(),
      artist: singers.join(', '),
      durationSec: interval > 0 ? Math.round(interval) : 0,
      syncType: 'word',
    });
  }
  return out;
}

export async function fetchQqMusicCandidate(candidateId, meta, opts = {}) {
  const durationMs = Number(meta?.duration || 0) > 0 ? Math.round(meta.duration * 1000) : 0;
  return fetchQqLyricsByMid(candidateId, durationMs, opts);
}

import { cleanTrackTitle, cleanTrackArtist, extractPrimaryArtist, splitTrackArtistAndTitle } from './lyrics.js';

const ORIGIN = 'https://api.spicylyrics.org';
const MAX_RESPONSE_BYTES = 1024 * 1024;
const ALLOWED_PROVIDERS = new Set(['spicy_lyrics', 'apple_music', 'spotify', 'unknown']);
export const SPICY_LYRICS_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30-day ToS cache limit
const inFlight = new Map();
let backoffUntil = 0;

export function isSpicyLyricsCacheExpired(updatedAt, now = Date.now()) {
  if (!updatedAt) return true;
  const ts = updatedAt instanceof Date ? updatedAt.getTime() : Date.parse(String(updatedAt));
  if (!Number.isFinite(ts)) return true;
  return (now - ts) >= SPICY_LYRICS_CACHE_TTL_MS;
}

export function resetSpicyLyricsState() {
  inFlight.clear();
  backoffUntil = 0;
}

export function getSpicyLyricsApiKey() {
  const raw = (process.env.SPICY_LYRICS_API_KEY || process.env.SPICY_LYRICS_SECRET_KEY || '').trim();
  if (!raw || raw.length < 10 || /\s/.test(raw)) return null;
  return raw;
}

const MAX_META_LEN = 512;

function normalized(value) {
  return String(value || '').slice(0, MAX_META_LEN).normalize('NFKC').toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function titleKey(title) {
  return normalized(cleanTrackTitle(title).replace(/\([^()]*remaster[^()]*\)|\[[^[\]]*remaster[^[\]]*\]/gi, ''));
}

function safeHttpsUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function formatLrcTimestamp(seconds) {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const totalCentis = Math.round(safe * 100);
  const mins = Math.floor(totalCentis / 6000);
  const secs = Math.floor((totalCentis % 6000) / 100);
  const centis = totalCentis % 100;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(centis).padStart(2, '0')}`;
}

function sanitizeContributor(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const username = typeof raw.username === 'string' ? raw.username.trim().slice(0, 120) : '';
  if (!username) return null;
  const out = { username };
  if (typeof raw.id === 'string' && raw.id.trim()) out.id = raw.id.trim().slice(0, 64);
  const url = safeHttpsUrl(raw.url);
  if (url) out.url = url;
  return out;
}

export function extractAttribution(body) {
  const provider = ALLOWED_PROVIDERS.has(body?.source) ? body.source : 'unknown';
  const attribution = { provider };

  if (Array.isArray(body?.SongWriters)) {
    const writers = body.SongWriters
      .filter(w => typeof w === 'string' && w.trim())
      .map(w => w.trim().slice(0, 120))
      .slice(0, 20);
    if (writers.length > 0) attribution.songWriters = writers;
  }

  // Per Spicy Lyrics API ToS: uploader and maker are present ONLY on community syncs (`source === "spicy_lyrics"`).
  if (provider === 'spicy_lyrics' && body?.UploadAttribution && typeof body.UploadAttribution === 'object') {
    const uploader = sanitizeContributor(body.UploadAttribution.Uploader);
    if (uploader) attribution.uploader = uploader;
    const maker = sanitizeContributor(body.UploadAttribution.Maker);
    if (maker) attribution.maker = maker;
  }

  return attribution;
}

function joinSyllables(syllables) {
  let text = '';
  for (let i = 0; i < syllables.length; i++) {
    const syl = syllables[i];
    text += syl.text;
    if (!syl.partOfWord && i < syllables.length - 1) text += ' ';
  }
  return text.trim();
}

function parseVocalGroup(group) {
  if (!group || !Array.isArray(group.Syllables) || group.Syllables.length === 0) return null;
  const syllables = [];
  for (const raw of group.Syllables) {
    if (!raw || typeof raw.Text !== 'string') continue;
    const text = raw.Text;
    if (!text.length) continue;
    const startSec = Number(raw.StartTime);
    const endSec = Number(raw.EndTime);
    if (!Number.isFinite(startSec) || startSec < 0) continue;
    const startMs = Math.round(startSec * 1000);
    const endMs = Number.isFinite(endSec) && endSec >= startSec
      ? Math.round(endSec * 1000)
      : startMs + 120;
    const entry = { text, startMs, endMs };
    if (raw.IsPartOfWord === true) entry.partOfWord = true;
    syllables.push(entry);
  }
  if (syllables.length === 0) return null;

  const text = joinSyllables(syllables);
  if (!text) return null;

  const groupStartSec = Number(group.StartTime);
  const groupEndSec = Number(group.EndTime);
  const startMs = Number.isFinite(groupStartSec) && groupStartSec >= 0
    ? Math.round(groupStartSec * 1000)
    : syllables[0].startMs;
  const endMs = Number.isFinite(groupEndSec) && groupEndSec * 1000 >= startMs
    ? Math.round(groupEndSec * 1000)
    : syllables[syllables.length - 1].endMs;

  return { startMs, endMs, text, syllables };
}

function buildEnhancedLine(lineStartMs, syllables, lineEndMs) {
  let out = `[${formatLrcTimestamp(lineStartMs / 1000)}]`;
  for (let i = 0; i < syllables.length; i++) {
    const s = syllables[i];
    const safeSyl = String(s.text || '').replace(/\r?\n+/g, ' ');
    out += `<${formatLrcTimestamp(s.startMs / 1000)}>${safeSyl}`;
    if (!s.partOfWord && i < syllables.length - 1) out += ' ';
  }
  const finalEnd = Math.max(lineEndMs, syllables[syllables.length - 1]?.endMs || lineStartMs);
  out += `<${formatLrcTimestamp(finalEnd / 1000)}>`;
  return out;
}

export function convertSpicyLyricsBody(body) {
  if (!body || typeof body !== 'object') return null;
  const attribution = extractAttribution(body);

  if (body.Type === 'Syllable' && Array.isArray(body.Content)) {
    const lrcLines = [];
    const enhancedLines = [];
    const richLines = [];

    for (const item of body.Content) {
      if (!item || item.Type !== 'Vocal') continue;
      const lead = parseVocalGroup(item.Lead);
      if (!lead) continue;

      const background = [];
      if (Array.isArray(item.Background)) {
        for (const bg of item.Background) {
          const parsedBg = parseVocalGroup(bg);
          if (parsedBg) background.push(parsedBg);
        }
      }

      const lineStartMs = background.reduce((min, bg) => Math.min(min, bg.startMs), lead.startMs);
      const lineEndMs = background.reduce((max, bg) => Math.max(max, bg.endMs), lead.endMs);

      const safeLeadText = lead.text.replace(/\r?\n+/g, ' ');
      lrcLines.push(`[${formatLrcTimestamp(lead.startMs / 1000)}]${safeLeadText}`);
      enhancedLines.push(buildEnhancedLine(lead.startMs, lead.syllables, lead.endMs));

      const rich = {
        startMs: lineStartMs,
        endMs: lineEndMs,
        text: lead.text,
        syllables: lead.syllables,
      };
      if (item.OppositeAligned === true) rich.opposite = true;
      if (background.length > 0) rich.background = background;
      richLines.push(rich);
    }

    if (richLines.length === 0) return null;
    return {
      synced: true,
      type: 'syllable',
      lyrics: lrcLines.join('\n'),
      enhancedLyrics: enhancedLines.join('\n'),
      source: 'spicy_lyrics',
      attribution,
      richLines,
    };
  }

  if (body.Type === 'Line' && Array.isArray(body.Content)) {
    const lrcLines = [];
    const richLines = [];

    for (const item of body.Content) {
      if (!item || item.Type !== 'Vocal') continue;
      const text = typeof item.Text === 'string' ? item.Text.trim() : '';
      const startSec = Number(item.StartTime);
      const endSec = Number(item.EndTime);
      if (!text || !Number.isFinite(startSec) || startSec < 0) continue;

      const startMs = Math.round(startSec * 1000);
      const endMs = Number.isFinite(endSec) && endSec * 1000 > startMs
        ? Math.round(endSec * 1000)
        : null;

      const safeText = text.replace(/\r?\n+/g, ' ');
      lrcLines.push(`[${formatLrcTimestamp(startSec)}]${safeText}`);
      const rich = { startMs, text };
      if (endMs !== null) rich.endMs = endMs;
      if (item.OppositeAligned === true) rich.opposite = true;
      richLines.push(rich);
    }

    if (richLines.length === 0) return null;
    return {
      synced: true,
      type: 'line',
      lyrics: lrcLines.join('\n'),
      source: 'spicy_lyrics',
      attribution,
      richLines,
    };
  }

  if (body.Type === 'Static' && Array.isArray(body.Lines)) {
    const textLines = body.Lines
      .map(line => (typeof line?.Text === 'string' ? line.Text.trimEnd() : ''))
      .filter(line => line.length > 0);
    if (textLines.length === 0) return null;
    return {
      synced: false,
      type: 'plain',
      lyrics: textLines.join('\n'),
      source: 'spicy_lyrics',
      attribution,
    };
  }

  return null;
}

export function pickSearchResult(results, target) {
  if (!Array.isArray(results) || results.length === 0) return null;
  const targetDuration = Number(target.duration);
  const hasDuration = Number.isFinite(targetDuration) && targetDuration > 0;
  const targetTitle = titleKey(target.title);
  const targetArtists = [cleanTrackArtist(target.artist), extractPrimaryArtist(target.artist)]
    .map(normalized)
    .filter(Boolean);

  for (const item of results.slice(0, 5)) {
    if (!item || typeof item.id !== 'string' || !/^[A-Za-z0-9]{10,40}$/.test(item.id)) continue;
    const hasItemDur = item.duration != null && item.duration !== '' && Number.isFinite(Number(item.duration)) && Number(item.duration) > 0;
    const itemDur = hasItemDur ? Number(item.duration) : NaN;
    const durDiff = hasDuration && hasItemDur ? Math.abs(itemDur - targetDuration) : 0;

    if (item.tier === 'exact') {
      if (hasDuration && hasItemDur && durDiff > 6) continue;
      return item;
    }

    if (item.tier === 'likely') {
      if (hasDuration && (!hasItemDur || durDiff > 3.5)) continue;
      if (titleKey(item.title) !== targetTitle) continue;
      const itemArtists = Array.isArray(item.artists) ? item.artists.map(a => normalized(cleanTrackArtist(a))).filter(Boolean) : [];
      if (targetArtists.length > 0 && !itemArtists.some(a => targetArtists.includes(a))) continue;
      return item;
    }
  }
  return null;
}

async function requestJson(url, { fetchImpl, timeoutMs, apiKey }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      signal: controller.signal,
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
        'User-Agent': 'TuneCloud/0.1.0 (https://github.com/skippingclass/TuneCloud)',
      },
    });

    if (response.status === 429 || response.status === 503) {
      const retryAfter = Number(response.headers.get('retry-after') || response.headers.get('ratelimit-reset') || 15);
      const waitSec = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 120) : 15;
      backoffUntil = Math.max(backoffUntil, Date.now() + waitSec * 1000);
      await response.body?.cancel();
      return { status: response.status, data: null, fatal: true };
    }

    if (response.status === 401 || response.status === 403) {
      backoffUntil = Math.max(backoffUntil, Date.now() + 60 * 1000);
      await response.body?.cancel();
      return { status: response.status, data: null, fatal: true };
    }

    if (response.status === 404) {
      await response.body?.cancel();
      return { status: 404, data: null, fatal: false };
    }

    if (!response.ok) {
      await response.body?.cancel();
      return { status: response.status, data: null, fatal: response.status >= 500 };
    }

    if (Number(response.headers.get('content-length')) > MAX_RESPONSE_BYTES) {
      await response.body?.cancel();
      return { status: 0, data: null, fatal: false };
    }

    if (!response.body) return { status: response.status, data: null, fatal: false };
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > MAX_RESPONSE_BYTES) {
        controller.abort();
        return { status: 0, data: null, fatal: false };
      }
      chunks.push(Buffer.from(chunk));
    }

    try {
      const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      return { status: response.status, data, fatal: false };
    } catch {
      return { status: response.status, data: null, fatal: false };
    }
  } catch {
    return { status: 0, data: null, fatal: true };
  } finally {
    clearTimeout(timer);
  }
}

async function lookup(target, options) {
  const params = new URLSearchParams();
  const cleanedTitle = cleanTrackTitle(target.title) || target.title;
  params.set('title', cleanedTitle);
  const cleanedArtist = cleanTrackArtist(target.artist);
  if (cleanedArtist) params.set('artist', cleanedArtist);
  if (target.album && String(target.album).trim()) params.set('album', String(target.album).trim());
  const dur = Number(target.duration);
  if (Number.isFinite(dur) && dur > 0) params.set('duration', dur.toFixed(3));
  params.set('limit', '5');

  const searchRes = await requestJson(`${ORIGIN}/v1/tracks/search?${params}`, options);
  if (!searchRes.data?.Body?.results) return null;

  const match = pickSearchResult(searchRes.data.Body.results, target);
  if (!match) return null;

  const candidateIds = [match.id];
  if (Array.isArray(match.variants) && match.variants.length > 0) {
    const variant = match.variants.find(v => {
      if (!v || typeof v.id !== 'string' || v.id === match.id || !/^[A-Za-z0-9]{10,40}$/.test(v.id)) return false;
      const hasVarDur = v.duration != null && v.duration !== '' && Number.isFinite(Number(v.duration)) && Number(v.duration) > 0;
      if (Number.isFinite(dur) && dur > 0 && hasVarDur) {
        return Math.abs(Number(v.duration) - dur) <= 2.5;
      }
      return true;
    });
    if (variant) candidateIds.push(variant.id);
  }

  for (const trackId of candidateIds) {
    const lyricsRes = await requestJson(`${ORIGIN}/v1/lyrics/${encodeURIComponent(trackId)}`, options);
    if (lyricsRes.fatal) return null;
    if (lyricsRes.status === 200 && lyricsRes.data?.Body) {
      const converted = convertSpicyLyricsBody(lyricsRes.data.Body);
      if (converted) return converted;
    }
  }
  return null;
}

export async function fetchSpicyLyrics(metadata, { fetchImpl = globalThis.fetch, timeoutMs = 5000 } = {}) {
  const apiKey = getSpicyLyricsApiKey();
  if (!apiKey) return null;
  if (Date.now() < backoffUntil) return null;

  const { title, artist } = splitTrackArtistAndTitle(metadata?.artist, metadata?.title);
  if (!title || !artist) return null;

  const target = {
    title,
    artist,
    album: metadata?.album || null,
    duration: metadata?.duration || null,
  };
  const key = JSON.stringify([target, apiKey.slice(-8)]);
  if (inFlight.has(key)) return inFlight.get(key);
  if (inFlight.size >= 100) return null;

  const request = lookup(target, { fetchImpl, timeoutMs, apiKey });
  inFlight.set(key, request);
  try {
    return await request;
  } finally {
    inFlight.delete(key);
  }
}

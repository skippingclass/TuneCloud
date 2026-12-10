import fs from 'fs';
import crypto from 'crypto';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
function getCoversDir() {
  return path.resolve(process.env.COVERS_DIR || path.join(__dirname, '../covers'));
}
const TOKEN_URL = 'https://accounts.spotify.com/api/token';
const SEARCH_URL = 'https://api.spotify.com/v1/search';

export const REQUEST_TIMEOUT_MS = 5000;
export const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours for successful artist info
export const NEGATIVE_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes for confirmed "not found"
export const IMAGE_MISS_TTL_MS = 30 * 60 * 1000; // 30 minutes for artist image miss cache
export const MAX_CACHE_SIZE = 500;
export const MAX_IMAGE_SIZE = 10 * 1024 * 1024; // 10 MB maximum image size
const MAX_CONCURRENT_IMAGE_FETCHES = 4;

let accessToken = null;
let tokenExpiresAt = 0;
let tokenPromise = null;
const imageInFlight = new Map();
let activeImageFetches = 0;
const imageFetchWaiters = [];

async function withImageFetchSlot(fn) {
  while (activeImageFetches >= MAX_CONCURRENT_IMAGE_FETCHES) {
    await new Promise((resolve) => imageFetchWaiters.push(resolve));
  }
  activeImageFetches++;
  try {
    return await fn();
  } finally {
    activeImageFetches--;
    const next = imageFetchWaiters.shift();
    if (next) next();
  }
}

export function isSafeArtistImageUrl(raw) {
  if (!raw || typeof raw !== 'string') return false;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return false;
    const host = u.hostname.toLowerCase();
    return (
      host === 'i.scdn.co' ||
      host.endsWith('.scdn.co') ||
      host === 'dzcdn.net' ||
      host.endsWith('.dzcdn.net') ||
      host === 'api.deezer.com' ||
      host.endsWith('.deezer.com')
    );
  } catch {
    return false;
  }
}

function hasValidImageMagic(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return false;
  // JPEG (FF D8 FF)
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true;
  // PNG (89 50 4E 47 0D 0A 1A 0A)
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return true;
  // WebP (RIFF....WEBP)
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return true;
  // GIF87a / GIF89a
  if (buf.subarray(0, 4).toString('ascii') === 'GIF8') return true;
  return false;
}

export function normalizeArtistName(name) {
  return String(name || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ё/gi, 'е')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function isValidDeezerArtistImage(url) {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  // Deezer serves blank silhouettes when an artist has no uploaded photo.
  if (/\/images\/artist\/\/+/i.test(trimmed)) return false;
  if (/\/d41d8cd98f00b204e9800998ecf8427e\//i.test(trimmed)) return false;
  return true;
}

export function pickBestArtistMatch(candidates, queryName, { getName, getPopularity, hasImage }) {
  if (!Array.isArray(candidates) || !candidates.length) return null;
  const rawLower = String(queryName || '').toLowerCase().trim();
  const normalizedQuery = normalizeArtistName(queryName);
  if (!rawLower) return null;

  const withImages = candidates.filter((c) => c && hasImage(c));
  if (!withImages.length) return null;

  const exactMatches = withImages.filter((c) => String(getName(c) || '').toLowerCase().trim() === rawLower);
  const pool = exactMatches.length
    ? exactMatches
    : withImages.filter((c) => normalizeArtistName(getName(c)) === normalizedQuery);

  if (!pool.length) return null;

  return [...pool].sort((a, b) => (Number(getPopularity(b)) || 0) - (Number(getPopularity(a)) || 0))[0];
}

export class BoundedTtlCache {
  constructor({ maxSize = MAX_CACHE_SIZE, defaultTtlMs = CACHE_TTL_MS } = {}) {
    this.maxSize = maxSize;
    this.defaultTtlMs = defaultTtlMs;
    this.map = new Map();
  }

  get(key) {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    if (Date.now() >= entry.expiresAt) {
      this.map.delete(key);
      return undefined;
    }
    // Refresh LRU order
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  set(key, value, ttlMs = this.defaultTtlMs) {
    this.pruneExpired();
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.maxSize) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey !== undefined) this.map.delete(oldestKey);
    }
    this.map.set(key, { value, expiresAt: Date.now() + ttlMs });
  }

  has(key) {
    return this.get(key) !== undefined;
  }

  delete(key) {
    return this.map.delete(key);
  }

  clear() {
    this.map.clear();
  }

  get size() {
    return this.map.size;
  }

  pruneExpired() {
    const now = Date.now();
    for (const [key, entry] of this.map.entries()) {
      if (now >= entry.expiresAt) {
        this.map.delete(key);
      }
    }
  }
}

export const artistCache = new BoundedTtlCache({ maxSize: MAX_CACHE_SIZE, defaultTtlMs: CACHE_TTL_MS });
export const artistImageMissCache = new BoundedTtlCache({ maxSize: MAX_CACHE_SIZE * 2, defaultTtlMs: IMAGE_MISS_TTL_MS });
export const inFlight = new Map();

export async function fetchWithTimeout(url, options = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    if (!response.body) return response; // Also supports lightweight test transports.
    const limit = MAX_IMAGE_SIZE;
    if (Number(response.headers.get('content-length')) > limit) {
      controller.abort();
      throw new Error('Response too large');
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > limit) { controller.abort(); throw new Error('Response too large'); }
      chunks.push(Buffer.from(chunk));
    }
    return new Response(Buffer.concat(chunks), { status: response.status, statusText: response.statusText, headers: response.headers });
  } finally {
    clearTimeout(timer);
  }
}

function getPrimaryArtistName(name) {
  if (!name) return '';
  const parts = name.split(/\s*[,;]\s*|\s+(?:feat\.?|ft\.?|featuring|vs\.?)\s+/i);
  return (parts[0] || name).trim();
}

async function getSpotifyAccessToken() {
  if (accessToken && Date.now() < tokenExpiresAt) return accessToken;

  const clientId = process.env.SPOTIFY_CLIENT_ID;
  const clientSecret = process.env.SPOTIFY_CLIENT_SECRET;

  if (!clientId || !clientSecret) return null;

  if (tokenPromise) return tokenPromise;

  tokenPromise = (async () => {
    try {
      const basic = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
      const res = await fetchWithTimeout(TOKEN_URL, {
        method: 'POST',
        headers: {
          'Authorization': `Basic ${basic}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: 'grant_type=client_credentials',
      });

      if (!res.ok) {
        const isTransient = res.status >= 500 || res.status === 429;
        return { error: true, transient: isTransient };
      }

      const data = await res.json();
      if (typeof data?.access_token !== 'string' || !data.access_token || !Number.isFinite(Number(data.expires_in)) || Number(data.expires_in) <= 0) {
        return { error: true, transient: true };
      }
      accessToken = data.access_token;
      tokenExpiresAt = Date.now() + Math.max(10, Number(data.expires_in) - 60) * 1000;
      return accessToken;
    } catch {
      return { error: true, transient: true };
    } finally {
      tokenPromise = null;
    }
  })();

  return tokenPromise;
}

async function searchSpotifyArtist(name) {
  const tokenOrErr = await getSpotifyAccessToken();
  if (!tokenOrErr) {
    return { status: 'unconfigured' };
  }
  if (typeof tokenOrErr === 'object' && tokenOrErr.error) {
    return { status: 'error', transient: tokenOrErr.transient };
  }
  const token = tokenOrErr;

  const query = `artist:"${name}"`;
  const url = `${SEARCH_URL}?q=${encodeURIComponent(query)}&type=artist&limit=10`;

  try {
    const res = await fetchWithTimeout(url, {
      headers: { 'Authorization': `Bearer ${token}` },
    });

    if (!res.ok) {
      if (res.status === 401) {
        accessToken = null;
      }
      return { status: 'error', transient: res.status >= 500 || res.status === 429 };
    }

    const data = await res.json();
    const artists = data.artists?.items || [];
    if (!artists.length) return { status: 'not_found' };

    const match = pickBestArtistMatch(artists, name, {
      getName: (a) => a.name,
      getPopularity: (a) => a.followers?.total || 0,
      hasImage: (a) => Boolean(Array.isArray(a.images) && a.images.some((img) => isSafeArtistImageUrl(img?.url))),
    });
    if (!match) return { status: 'not_found' };

    const safeImages = (match.images || []).map((img) => img?.url).filter(isSafeArtistImageUrl);
    if (!safeImages.length) return { status: 'not_found' };

    return {
      status: 'found',
      artist: {
        id: match.id,
        name: match.name,
        image: safeImages[0],
        thumbnail: safeImages[safeImages.length - 1] || safeImages[0],
        followers: match.followers?.total || 0,
        genres: match.genres || [],
        source: 'spotify',
      },
    };
  } catch {
    return { status: 'error', transient: true };
  }
}

async function searchDeezerArtist(name) {
  if (!name) return { status: 'not_found' };
  const queries = [name];
  const primary = getPrimaryArtistName(name);
  if (primary && primary.toLowerCase() !== name.toLowerCase()) {
    queries.push(primary);
  }

  let anyTransientError = false;
  for (const q of queries) {
    try {
      const url = `https://api.deezer.com/search/artist?q=${encodeURIComponent(q)}&limit=10`;
      const res = await fetchWithTimeout(url);
      if (!res.ok) {
        if (res.status >= 500 || res.status === 429) anyTransientError = true;
        continue;
      }

      const data = await res.json();
      if (data?.error) {
        anyTransientError = true;
        continue;
      }
      const list = data?.data || [];
      if (!list.length) continue;

      const isSafeDeezerImg = (u) => isValidDeezerArtistImage(u) && isSafeArtistImageUrl(u);
      const match = pickBestArtistMatch(list, q, {
        getName: (a) => a.name,
        getPopularity: (a) => a.nb_fan || 0,
        hasImage: (a) => [a.picture_xl, a.picture_big, a.picture_medium, a.picture].some(isSafeDeezerImg),
      });

      if (match) {
        const image = [match.picture_xl, match.picture_big, match.picture_medium, match.picture].find(isSafeDeezerImg);
        if (!image) continue;
        const thumbnail = [match.picture_medium, match.picture_small, image].find(isSafeDeezerImg) || image;

        return {
          status: 'found',
          artist: {
            id: String(match.id),
            name: match.name,
            image,
            thumbnail,
            genres: [],
            source: 'deezer',
          },
        };
      }
    } catch {
      anyTransientError = true;
    }
  }

  if (anyTransientError) {
    return { status: 'error', transient: true };
  }
  return { status: 'not_found' };
}

async function executeSearch(clean, cacheKey) {
  // 1. Try Spotify first
  const spotifyRes = await searchSpotifyArtist(clean);
  if (spotifyRes.status === 'found') {
    artistCache.set(cacheKey, spotifyRes.artist, CACHE_TTL_MS);
    return spotifyRes.artist;
  }

  // 2. Try Deezer fallback
  const deezerRes = await searchDeezerArtist(clean);
  if (deezerRes.status === 'found') {
    artistCache.set(cacheKey, deezerRes.artist, CACHE_TTL_MS);
    return deezerRes.artist;
  }

  const isTransient =
    (spotifyRes.status === 'error' && spotifyRes.transient) ||
    (deezerRes.status === 'error' && deezerRes.transient);

  if (isTransient) {
    // DO NOT cache transient network errors for 24 hours!
    return null;
  }

  // Both services confirmed not found
  artistCache.set(cacheKey, null, NEGATIVE_CACHE_TTL_MS);
  return null;
}

export async function searchArtist(name) {
  if (!name || typeof name !== 'string') return null;
  const clean = name.trim();
  if (!clean) return null;

  const cacheKey = clean.toLowerCase();
  const cached = artistCache.get(cacheKey);
  if (cached !== undefined) {
    return cached;
  }

  // Request coalescing: reuse active in-flight request for identical key
  if (inFlight.has(cacheKey)) {
    return inFlight.get(cacheKey);
  }

  const promise = (async () => {
    try {
      return await executeSearch(clean, cacheKey);
    } finally {
      inFlight.delete(cacheKey);
    }
  })();

  inFlight.set(cacheKey, promise);
  return promise;
}

export async function getArtistImage(name, artistDbId) {
  const safeId = Number.isInteger(Number(artistDbId)) && Number(artistDbId) > 0 ? Number(artistDbId) : null;
  if (!safeId) return null;

  const coversDir = getCoversDir();
  const publicUrl = `/api/cover/artist_${safeId}.jpg`;
  const cached = path.join(coversDir, `artist_${safeId}.jpg`);
  try {
    await fs.promises.access(cached);
    return publicUrl;
  } catch {}

  if (process.env.ARTIST_IMAGE_LOOKUP === 'false') return null;

  const missKey = `${safeId}:${String(name || '').trim().toLowerCase()}`;
  if (artistImageMissCache.get(missKey) === true) {
    return null;
  }

  if (imageInFlight.has(safeId)) {
    return imageInFlight.get(safeId);
  }

  const promise = withImageFetchSlot(async () => {
    let tmpPath = null;
    try {
      const info = await searchArtist(name);
      if (!info?.image) {
        // Cache confirmed not-found lookups (when artistCache holds null) to avoid repeated churn.
        const cleanKey = String(name || '').trim().toLowerCase();
        if (cleanKey && artistCache.get(cleanKey) === null) {
          artistImageMissCache.set(missKey, true, IMAGE_MISS_TTL_MS);
        }
        return null;
      }

      if (!isSafeArtistImageUrl(info.image)) return null;

      let targetUrl = info.image;
      let imgRes = null;
      for (let hops = 0; hops < 4; hops++) {
        imgRes = await fetchWithTimeout(targetUrl, { redirect: 'manual' }, REQUEST_TIMEOUT_MS);
        if (imgRes.status >= 300 && imgRes.status < 400) {
          const loc = imgRes.headers.get('location');
          if (!loc) return null;
          const nextUrl = new URL(loc, targetUrl).toString();
          if (!isSafeArtistImageUrl(nextUrl)) return null;
          targetUrl = nextUrl;
          continue;
        }
        break;
      }
      if (!imgRes || !imgRes.ok) return null;

      const contentLength = parseInt(imgRes.headers.get('content-length'), 10);
      if (Number.isFinite(contentLength) && contentLength > MAX_IMAGE_SIZE) {
        return null;
      }

      const buf = Buffer.from(await imgRes.arrayBuffer());
      if (buf.length === 0 || buf.length > MAX_IMAGE_SIZE || !hasValidImageMagic(buf)) {
        return null;
      }

      await fs.promises.mkdir(coversDir, { recursive: true });
      tmpPath = path.join(coversDir, `.artist_${safeId}.${crypto.randomUUID()}.tmp`);
      await fs.promises.writeFile(tmpPath, buf);
      await fs.promises.rename(tmpPath, cached);
      tmpPath = null;
      artistImageMissCache.delete(missKey);
      return publicUrl;
    } catch {
      return null;
    } finally {
      if (tmpPath) await fs.promises.unlink(tmpPath).catch(() => {});
    }
  }).finally(() => {
    if (imageInFlight.get(safeId) === promise) {
      imageInFlight.delete(safeId);
    }
  });

  imageInFlight.set(safeId, promise);
  return promise;
}

import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { query } from './db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const BROWSER_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const FETCH_TIMEOUT_MS = 10_000;
const DOWNLOAD_TIMEOUT_MS = 25_000;
const MISS_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_MP4_BYTES = 25 * 1024 * 1024;
const MAX_TEXT_BYTES = 8 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const MAX_ALBUM_PAGES_PER_LOOKUP = 5;

const EDITION_RE =
  /\s*(?:[(\[][^()[\]]*(?:deluxe|edition|version|remaster|expanded|anniversary|special|bonus|explicit|reissue|complete|standard|clean)[^()[\]]*[)\]]|-\s*(?:single|ep|deluxe\b.*|.*\bedition\b.*|.*\bversion\b.*))\s*$/i;
// Suffixes Apple Music appends that do NOT represent a different release/artwork.
const FORMAT_NOISE_RE =
  /\s*(?:-\s*(?:single|ep)|[(\[]\s*(?:explicit|clean|standard|standard\s+edition|apple\s+music\s+edition|mastered\s+for\s+itunes)\s*[)\]])\s*$/i;
const AMBIENT_VIDEO_RE = /<amp-ambient-video[^>]+src="([^"]+\.m3u8)"/i;
// Keep JSON object matching scoped within the enclosing object (up to 1 nested brace level) so it cannot bleed into sibling fields.
const SHALLOW_OBJ_BODY = '(?:[^{}]|\\{[^{}]*\\}){0,3000}?';
const SQUARE_JSON_RE = new RegExp(`"(?:motionSquareVideo1x1|motionDetailSquare)"\\s*:\\s*\\{${SHALLOW_OBJ_BODY}"video"\\s*:\\s*"([^"]+\\.m3u8)"`, 's');
const TALL_VIDEO_RE = new RegExp(`"motionDetailTall"\\s*:\\s*\\{${SHALLOW_OBJ_BODY}"video"\\s*:\\s*"([^"]+\\.m3u8)"`, 's');
const ALBUM_LINK_RE = /music\.apple\.com\/[a-z]{2}\/album\/[^/"?]+\/(\d+)/g;

const inFlightLookups = new Map();
const inFlightDownloads = new Map();

export function getMotionCoversDir() {
  const coversDir = path.resolve(process.env.COVERS_DIR || path.join(__dirname, '../covers'));
  return path.join(coversDir, 'motion');
}

export function isSafeAppleMediaUrl(raw) {
  if (!raw || typeof raw !== 'string') return false;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return false;
    const host = u.hostname.toLowerCase();
    return (
      host === 'apple.com' ||
      host.endsWith('.apple.com') ||
      host === 'mzstatic.com' ||
      host.endsWith('.mzstatic.com')
    );
  } catch {
    return false;
  }
}

export function akey(str) {
  if (!str) return '';
  return String(str)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

export function looseMatch(a, b) {
  const ka = akey(a);
  const kb = akey(b);
  if (!ka || !kb) return false;
  return ka === kb || (ka.length >= 4 && kb.includes(ka)) || (kb.length >= 4 && ka.includes(kb));
}

export function plainAlbumName(name) {
  let out = String(name || '');
  for (let i = 0; i < 2; i++) {
    out = out.replace(EDITION_RE, '');
  }
  return out.trim() || String(name || '').trim();
}

export function stripFormatNoise(name) {
  let out = String(name || '');
  for (let i = 0; i < 2; i++) {
    out = out.replace(FORMAT_NOISE_RE, '');
  }
  return out.trim() || String(name || '').trim();
}

/**
 * Matches album titles strictly by edition so a deluxe/encore/sequel release (which has its own
 * distinct artwork, e.g. "REST IN BASS: ENCORE" vs "REST IN BASS" or "Album (Deluxe)" vs "Album")
 * never pulls another edition's animated cover. Only non-artwork Apple suffixes like "- Single",
 * "- EP", "(Explicit)", "(Clean)" are ignored.
 */
export function albumEditionMatches(targetAlbum, candidateAlbum) {
  const kt = akey(stripFormatNoise(targetAlbum));
  const kc = akey(stripFormatNoise(candidateAlbum));
  return Boolean(kt && kc && kt === kc);
}

export function albumIdFromUrl(url) {
  const clean = String(url || '').split('?')[0];
  const parts = clean.split('/');
  return parts[parts.length - 1] || '';
}

export function parseItunesAlbums(jsonText) {
  try {
    const data = typeof jsonText === 'string' ? JSON.parse(jsonText) : jsonText;
    const results = Array.isArray(data?.results) ? data.results : [];
    const hits = [];
    for (const item of results) {
      if (!item || (item.wrapperType !== 'collection' && item.wrapperType !== 'track')) continue;
      const url = String(item.collectionViewUrl || '').split('?')[0];
      if (!url || !isSafeAppleMediaUrl(url)) continue;
      hits.push({
        url,
        name: String(item.collectionName || ''),
        artist: String(item.artistName || ''),
        explicit: item.collectionExplicitness === 'explicit',
      });
    }
    return hits;
  } catch {
    return [];
  }
}

export function rankAlbums(hits, artist, albumName) {
  const targetKey = akey(albumName);
  const cleanTargetKey = akey(stripFormatNoise(albumName));

  const filtered = (hits || []).filter(
    (hit) => hit.url && albumEditionMatches(albumName, hit.name) && looseMatch(artist, hit.artist)
  );

  filtered.sort((a, b) => {
    const rankOf = (h) => {
      const k = akey(h.name);
      if (k === targetKey) return 0;
      if (akey(stripFormatNoise(h.name)) === cleanTargetKey) return 1;
      return 2;
    };
    const rDiff = rankOf(a) - rankOf(b);
    if (rDiff !== 0) return rDiff;
    if (a.explicit !== b.explicit) return a.explicit ? -1 : 1;
    return 0;
  });

  const seenIds = new Set();
  const out = [];
  for (const hit of filtered) {
    const id = albumIdFromUrl(hit.url);
    if (!id || seenIds.has(id)) continue;
    seenIds.add(id);
    out.push(hit.url);
  }
  return out;
}

export function extractAlbumIdsFromSearchHtml(html) {
  const ids = [];
  const seen = new Set();
  for (const match of String(html || '').matchAll(ALBUM_LINK_RE)) {
    const id = match[1];
    if (id && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
      if (ids.length >= 12) break;
    }
  }
  return ids;
}

function unescapeJsonUrl(raw) {
  if (!raw) return null;
  const cleaned = String(raw).replace(/\\\//g, '/').replace(/\\u0026/g, '&');
  return isSafeAppleMediaUrl(cleaned) ? cleaned : null;
}

export function extractVideoUrlsFromHtml(html) {
  const text = String(html || '');
  const squareRaw =
    text.match(AMBIENT_VIDEO_RE)?.[1] ||
    text.match(SQUARE_JSON_RE)?.[1] ||
    null;
  const tallRaw = text.match(TALL_VIDEO_RE)?.[1] || null;
  return {
    squareM3u8: unescapeJsonUrl(squareRaw),
    tallM3u8: unescapeJsonUrl(tallRaw),
  };
}

export function parseMasterPlaylist(m3u8Text, baseUrl) {
  const lines = String(m3u8Text || '').split(/\r?\n/);
  const variants = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;
    const attrs = line.slice('#EXT-X-STREAM-INF:'.length);

    let uriLine = '';
    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j].trim();
      if (!next) continue;
      if (next.startsWith('#EXT-X-STREAM-INF:')) {
        i = j - 1;
        break;
      }
      if (next.startsWith('#')) continue;
      uriLine = next;
      i = j;
      break;
    }
    if (!uriLine) continue;

    let url;
    try {
      url = new URL(uriLine, baseUrl).toString();
    } catch {
      continue;
    }
    if (!isSafeAppleMediaUrl(url)) continue;

    const codecsMatch = attrs.match(/CODECS="([^"]+)"/i);
    const resMatch = attrs.match(/RESOLUTION=(\d+)x(\d+)/i);
    const bwMatch = attrs.match(/(?:AVERAGE-BANDWIDTH|BANDWIDTH)=(\d+)/i);

    variants.push({
      url,
      codecs: codecsMatch ? codecsMatch[1] : '',
      width: resMatch ? Number(resMatch[1]) : 0,
      height: resMatch ? Number(resMatch[2]) : 0,
      bandwidth: bwMatch ? Number(bwMatch[1]) : 0,
    });
  }

  return variants;
}

export function selectBestVariant(variants, { variant = 'square' } = {}) {
  if (!Array.isArray(variants) || variants.length === 0) return null;

  // Strongly prefer H.264 (avc1) for universal browser playback (Linux/Firefox/Chrome/Safari/iOS).
  const h264 = variants.filter((v) => /avc1/i.test(v.codecs));
  const pool = h264.length > 0 ? h264 : variants;

  const idealWidth = variant === 'tall' ? 720 : 960;
  const maxPreferredWidth = 1150;

  const reasonable = pool.filter((v) => v.width > 0 && v.width <= maxPreferredWidth);
  const candidates = reasonable.length > 0 ? reasonable : pool;

  const sorted = [...candidates].sort((a, b) => {
    const distA = Math.abs((a.width || 0) - idealWidth);
    const distB = Math.abs((b.width || 0) - idealWidth);
    if (distA !== distB) return distA - distB;
    return (b.bandwidth || 0) - (a.bandwidth || 0);
  });

  return sorted[0] || null;
}

export function extractMp4FromVariantPlaylist(m3u8Text, baseUrl) {
  const lines = String(m3u8Text || '').split(/\r?\n/);

  for (const raw of lines) {
    const line = raw.trim();
    if (line.startsWith('#EXT-X-MAP:')) {
      const m = line.match(/URI="([^"]+)"/i);
      if (m?.[1]) {
        try {
          const resolved = new URL(m[1], baseUrl).toString();
          if (isSafeAppleMediaUrl(resolved) && /\.mp4(?:$|\?)/i.test(resolved)) {
            return resolved;
          }
        } catch {}
      }
    }
  }

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (/\.mp4(?:$|\?)/i.test(line)) {
      try {
        const resolved = new URL(line, baseUrl).toString();
        if (isSafeAppleMediaUrl(resolved)) return resolved;
      } catch {}
    }
  }

  return null;
}

async function fetchSafeApple(url, { headers, timeoutMs }, fetchImpl = fetch) {
  let currentUrl = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!isSafeAppleMediaUrl(currentUrl)) {
      throw new Error('Disallowed external URL');
    }
    const res = await fetchImpl(currentUrl, {
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers?.get?.('location');
      res.body?.cancel?.().catch?.(() => {});
      if (!loc || hop === MAX_REDIRECTS) {
        throw new Error('Invalid or excessive redirects');
      }
      currentUrl = new URL(loc, currentUrl).toString();
      if (!isSafeAppleMediaUrl(currentUrl)) {
        throw new Error('Disallowed redirect URL');
      }
      continue;
    }
    if (res.url && !isSafeAppleMediaUrl(res.url)) {
      res.body?.cancel?.().catch?.(() => {});
      throw new Error('Disallowed redirect URL');
    }
    return res;
  }
  throw new Error('Excessive redirects');
}

async function fetchText(url, fetchImpl = fetch) {
  const res = await fetchSafeApple(
    url,
    {
      headers: {
        'User-Agent': BROWSER_UA,
        'Accept-Language': 'en-US,en;q=0.9',
      },
      timeoutMs: FETCH_TIMEOUT_MS,
    },
    fetchImpl
  );
  if (!res.ok) {
    res.body?.cancel?.().catch?.(() => {});
    throw new Error(`HTTP ${res.status}`);
  }
  const contentLength = Number(res.headers?.get?.('content-length') || 0);
  if (contentLength > MAX_TEXT_BYTES) {
    res.body?.cancel?.().catch?.(() => {});
    throw new Error(`Text response exceeds limit (${contentLength} bytes)`);
  }
  if (!res.body) {
    const text = await res.text();
    if (Buffer.byteLength(text, 'utf8') > MAX_TEXT_BYTES) {
      throw new Error('Text response exceeded maximum allowed size');
    }
    return text;
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of res.body) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_TEXT_BYTES) {
      res.body?.cancel?.().catch?.(() => {});
      throw new Error('Text response exceeded maximum allowed size');
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function searchAppleMusicForAlbum({ artist, album, sampleTrack }, fetchImpl = fetch) {
  const cleanArtist = String(artist || '').trim();
  const cleanAlbum = String(album || '').trim();
  const cleanTitle = String(sampleTrack || '').trim();
  const name = cleanAlbum || cleanTitle;
  if (!cleanArtist || !name) return null;

  const isSingle = !cleanAlbum || looseMatch(plainAlbumName(cleanAlbum), plainAlbumName(cleanTitle));
  const rawTerms = [
    `${cleanArtist} ${name}`,
    `${cleanArtist} ${plainAlbumName(name)}`,
    isSingle && cleanTitle ? `${cleanArtist} ${cleanTitle}` : null,
  ].filter(Boolean);

  const terms = [...new Set(rawTerms.map((t) => t.replace(/\s+/g, ' ').trim()).filter(Boolean))];
  const songTerm = cleanTitle ? `${cleanArtist} ${cleanTitle}`.replace(/\s+/g, ' ').trim() : '';

  let hadNetworkSuccess = false;

  const fetchItunes = async (term, entity) => {
    try {
      const text = await fetchText(
        `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&entity=${entity}&limit=10`,
        fetchImpl
      );
      hadNetworkSuccess = true;
      return parseItunesAlbums(text);
    } catch {
      return [];
    }
  };

  const fetchWebAlbums = async (term) => {
    try {
      const html = await fetchText(
        `https://music.apple.com/us/search?term=${encodeURIComponent(term)}`,
        fetchImpl
      );
      hadNetworkSuccess = true;
      const ids = extractAlbumIdsFromSearchHtml(html);
      if (ids.length === 0) return [];
      const lookupText = await fetchText(
        `https://itunes.apple.com/lookup?id=${ids.join(',')}`,
        fetchImpl
      );
      return parseItunesAlbums(lookupText);
    } catch {
      return [];
    }
  };

  const stages = [
    async () => {
      const hits = [];
      if (songTerm) hits.push(...(await fetchItunes(songTerm, 'song')));
      for (const term of terms) {
        hits.push(...(await fetchItunes(term, 'album')));
      }
      return hits;
    },
    async () => {
      const hits = [];
      for (const term of terms) {
        hits.push(...(await fetchWebAlbums(term)));
      }
      return hits;
    },
  ];

  const triedIds = new Set();
  let pagesFetched = 0;

  for (const stage of stages) {
    const hits = await stage();
    const rankedUrls = rankAlbums(hits, cleanArtist, name);
    for (const url of rankedUrls) {
      if (pagesFetched >= MAX_ALBUM_PAGES_PER_LOOKUP) break;
      const appleId = albumIdFromUrl(url);
      if (!appleId || triedIds.has(appleId)) continue;
      triedIds.add(appleId);
      pagesFetched++;

      let html;
      try {
        html = await fetchText(url, fetchImpl);
        hadNetworkSuccess = true;
      } catch {
        continue;
      }

      const { squareM3u8, tallM3u8 } = extractVideoUrlsFromHtml(html);
      if (squareM3u8 || tallM3u8) {
        return {
          found: true,
          appleAlbumId: appleId,
          squareM3u8,
          tallM3u8,
        };
      }
    }
    if (pagesFetched >= MAX_ALBUM_PAGES_PER_LOOKUP) break;
  }

  return hadNetworkSuccess ? { found: false } : null;
}

async function resolveMp4UrlFromMaster(masterM3u8Url, variant, fetchImpl = fetch) {
  const masterText = await fetchText(masterM3u8Url, fetchImpl);
  const variants = parseMasterPlaylist(masterText, masterM3u8Url);
  const chosen = selectBestVariant(variants, { variant });
  if (!chosen) return null;

  const variantText = await fetchText(chosen.url, fetchImpl);
  return extractMp4FromVariantPlaylist(variantText, chosen.url);
}

async function downloadMp4ToCache(mp4Url, targetFilename, fetchImpl = fetch) {
  if (!isSafeAppleMediaUrl(mp4Url)) {
    throw new Error('Disallowed MP4 URL');
  }
  const motionDir = getMotionCoversDir();
  await fsp.mkdir(motionDir, { recursive: true });

  const finalPath = path.join(motionDir, targetFilename);
  const tmpPath = path.join(
    motionDir,
    `.${targetFilename}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`
  );

  const res = await fetchSafeApple(
    mp4Url,
    {
      headers: { 'User-Agent': BROWSER_UA },
      timeoutMs: DOWNLOAD_TIMEOUT_MS,
    },
    fetchImpl
  );

  if (!res.ok || !res.body) {
    res.body?.cancel?.().catch?.(() => {});
    throw new Error(`MP4 download failed: HTTP ${res.status}`);
  }

  const contentLength = Number(res.headers?.get?.('content-length') || 0);
  if (contentLength > MAX_MP4_BYTES) {
    res.body?.cancel?.().catch?.(() => {});
    throw new Error(`MP4 exceeds limit (${contentLength} bytes)`);
  }

  const writer = fs.createWriteStream(tmpPath);
  let writeError = null;
  let pendingReject = null;
  const onWriterError = (err) => {
    writeError = err;
    if (pendingReject) {
      const reject = pendingReject;
      pendingReject = null;
      reject(err);
    }
  };
  writer.on('error', onWriterError);

  let totalBytes = 0;
  const headerChunks = [];
  let headerBytes = 0;

  try {
    for await (const chunk of res.body) {
      if (writeError) throw writeError;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > MAX_MP4_BYTES) {
        res.body?.cancel?.().catch?.(() => {});
        throw new Error('MP4 exceeded maximum allowed size');
      }
      if (headerBytes < 16) {
        headerChunks.push(buf);
        headerBytes += buf.length;
      }
      if (!writer.write(buf)) {
        await new Promise((resolve, reject) => {
          if (writeError) {
            reject(writeError);
            return;
          }
          const onDrain = () => {
            pendingReject = null;
            resolve();
          };
          pendingReject = (err) => {
            writer.off('drain', onDrain);
            reject(err);
          };
          writer.once('drain', onDrain);
        });
      }
    }

    if (writeError) throw writeError;

    await new Promise((resolve, reject) => {
      if (writeError) {
        reject(writeError);
        return;
      }
      const onFinish = () => {
        pendingReject = null;
        resolve();
      };
      pendingReject = (err) => {
        writer.off('finish', onFinish);
        reject(err);
      };
      writer.once('finish', onFinish);
      writer.end();
    });

    const head = Buffer.concat(headerChunks).subarray(0, 16);
    if (totalBytes < 1024 || head.length < 12 || head.subarray(4, 8).toString('ascii') !== 'ftyp') {
      throw new Error('Downloaded file is not a valid MP4');
    }

    await fsp.rename(tmpPath, finalPath);
    return finalPath;
  } catch (err) {
    res.body?.cancel?.().catch?.(() => {});
    writer.destroy();
    await fsp.unlink(tmpPath).catch(() => {});
    throw err;
  } finally {
    writer.off('error', onWriterError);
  }
}

async function resolveCachedMotionFile(filename) {
  if (!filename || path.basename(filename) !== filename || !filename.endsWith('.mp4')) {
    return null;
  }
  const motionDir = getMotionCoversDir();
  const fullPath = path.join(motionDir, filename);
  try {
    const [realDir, realFile] = await Promise.all([fsp.realpath(motionDir), fsp.realpath(fullPath)]);
    const rel = path.relative(realDir, realFile);
    if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
    const stat = await fsp.stat(realFile);
    if (!stat.isFile() || stat.size < 1024) return null;
    return realFile;
  } catch {
    return null;
  }
}

const MAX_CONCURRENT_MOTION_LOOKUPS = 3;
const MAX_MOTION_LOOKUP_WAITERS = 12;
const MAX_CONCURRENT_MOTION_DOWNLOADS = 2;
const MAX_MOTION_DOWNLOAD_WAITERS = 8;

function createSemaphore(maxConcurrent, maxWaiters) {
  let active = 0;
  const waiters = [];
  const release = () => {
    active = Math.max(0, active - 1);
    const next = waiters.shift();
    if (!next) return;
    active += 1;
    Promise.resolve().then(next.fn).then(next.resolve, next.reject).finally(release);
  };
  return (fn) => {
    if (active < maxConcurrent) {
      active += 1;
      return Promise.resolve().then(fn).finally(release);
    }
    if (waiters.length >= maxWaiters) {
      return Promise.resolve(null);
    }
    return new Promise((resolve, reject) => {
      waiters.push({ resolve, reject, fn });
    });
  };
}

const withMotionLookupSlot = createSemaphore(MAX_CONCURRENT_MOTION_LOOKUPS, MAX_MOTION_LOOKUP_WAITERS);
const withMotionDownloadSlot = createSemaphore(MAX_CONCURRENT_MOTION_DOWNLOADS, MAX_MOTION_DOWNLOAD_WAITERS);

async function ensureVariantCached(albumId, variant, m3u8Url, existingFilename, fetchImpl = fetch) {
  if (!m3u8Url) return null;
  if (existingFilename) {
    const existingPath = await resolveCachedMotionFile(existingFilename);
    if (existingPath) return { filePath: existingPath, filename: existingFilename };
  }

  const key = `${albumId}:${variant}`;
  if (inFlightDownloads.has(key)) {
    return inFlightDownloads.get(key);
  }

  const promise = withMotionDownloadSlot(async () => {
    const targetFilename = `album_${albumId}_${variant}.mp4`;
    const mp4Url = await resolveMp4UrlFromMaster(m3u8Url, variant, fetchImpl);
    if (!mp4Url) return null;
    const filePath = await downloadMp4ToCache(mp4Url, targetFilename, fetchImpl);
    const column = variant === 'tall' ? 'tall_file' : 'square_file';
    await query(
      `UPDATE album_motion_covers SET ${column} = $1, updated_at = NOW() WHERE album_id = $2`,
      [targetFilename, albumId]
    );
    return { filePath, filename: targetFilename };
  });

  inFlightDownloads.set(key, promise);
  try {
    return await promise;
  } finally {
    inFlightDownloads.delete(key);
  }
}

async function getAlbumLookupMetadata(albumId) {
  const { rows } = await query(
    `SELECT al.id, al.title,
            COALESCE(ar.name, (
              SELECT COALESCE(t.album_artist_credit, ta.name)
              FROM tracks t
              LEFT JOIN artists ta ON ta.id = t.artist_id
              WHERE t.album_id = al.id AND t.missing_since IS NULL
              ORDER BY t.disc_number, t.track_number NULLS LAST, t.id
              LIMIT 1
            )) AS artist,
            (
              SELECT t.title
              FROM tracks t
              WHERE t.album_id = al.id AND t.missing_since IS NULL
              ORDER BY t.disc_number, t.track_number NULLS LAST, t.id
              LIMIT 1
            ) AS sample_track
     FROM albums al
     LEFT JOIN artists ar ON ar.id = al.artist_id
     WHERE al.id = $1`,
    [albumId]
  );
  return rows[0] || null;
}

async function unlinkMotionFileSafe(filename) {
  if (!filename || path.basename(filename) !== filename || !filename.endsWith('.mp4')) return;
  const fullPath = path.join(getMotionCoversDir(), filename);
  await fsp.unlink(fullPath).catch(() => {});
}

async function lookupAndPersistAlbum(albumId, { fetchImpl = fetch, force = false, allowExternal = true } = {}) {
  while (inFlightLookups.has(albumId)) {
    const existingInFlight = inFlightLookups.get(albumId);
    if (!existingInFlight) break;
    // Never let an unauthenticated DB-only lookup starve a concurrent authenticated Apple lookup.
    if (existingInFlight.allowExternal || !allowExternal) {
      if (!force || existingInFlight.force) {
        return existingInFlight.promise;
      }
    }
    await existingInFlight.promise.catch(() => {});
  }

  const promise = (async () => {
    const { rows } = await query(
      `SELECT album_id, status, apple_album_id, square_m3u8, tall_m3u8, square_file, tall_file, checked_at
       FROM album_motion_covers
       WHERE album_id = $1`,
      [albumId]
    );
    const cached = rows[0] || null;

    if (!force && cached) {
      if (cached.status === 'ready' && (cached.square_m3u8 || cached.tall_m3u8)) {
        return cached;
      }
      if (cached.status === 'miss') {
        const ageMs = Date.now() - new Date(cached.checked_at).getTime();
        if (Number.isFinite(ageMs) && ageMs < MISS_TTL_MS) {
          return cached;
        }
      }
    }

    if (!allowExternal || process.env.MOTION_COVER_LOOKUP === 'false') {
      return cached || { album_id: albumId, status: 'miss', square_m3u8: null, tall_m3u8: null };
    }

    const meta = await getAlbumLookupMetadata(albumId);
    if (!meta || !meta.artist || !meta.title) {
      return { album_id: albumId, status: 'miss', square_m3u8: null, tall_m3u8: null };
    }

    const result = await withMotionLookupSlot(() =>
      searchAppleMusicForAlbum(
        { artist: meta.artist, album: meta.title, sampleTrack: meta.sample_track },
        fetchImpl
      )
    );

    // Transient network failure or global lookup semaphore saturated: do not overwrite with a 30-day miss.
    if (result === null) {
      return cached || { album_id: albumId, status: 'miss', square_m3u8: null, tall_m3u8: null };
    }

    if (!result.found) {
      await query(
        `INSERT INTO album_motion_covers (album_id, status, apple_album_id, square_m3u8, tall_m3u8, square_file, tall_file, checked_at, updated_at)
         VALUES ($1, 'miss', NULL, NULL, NULL, NULL, NULL, NOW(), NOW())
         ON CONFLICT (album_id) DO UPDATE SET
           status = 'miss',
           apple_album_id = NULL,
           square_m3u8 = NULL,
           tall_m3u8 = NULL,
           square_file = NULL,
           tall_file = NULL,
           checked_at = NOW(),
           updated_at = NOW()`,
        [albumId]
      );
      if (cached?.square_file) await unlinkMotionFileSafe(cached.square_file);
      if (cached?.tall_file) await unlinkMotionFileSafe(cached.tall_file);
      return { album_id: albumId, status: 'miss', square_m3u8: null, tall_m3u8: null, square_file: null, tall_file: null };
    }

    const squareChanged = cached && (cached.apple_album_id !== result.appleAlbumId || cached.square_m3u8 !== result.squareM3u8);
    const tallChanged = cached && (cached.apple_album_id !== result.appleAlbumId || cached.tall_m3u8 !== result.tallM3u8);
    const nextSquareFile = squareChanged ? null : (cached?.square_file || null);
    const nextTallFile = tallChanged ? null : (cached?.tall_file || null);

    await query(
      `INSERT INTO album_motion_covers (album_id, status, apple_album_id, square_m3u8, tall_m3u8, square_file, tall_file, checked_at, updated_at)
       VALUES ($1, 'ready', $2, $3, $4, $5, $6, NOW(), NOW())
       ON CONFLICT (album_id) DO UPDATE SET
         status = 'ready',
         apple_album_id = EXCLUDED.apple_album_id,
         square_m3u8 = EXCLUDED.square_m3u8,
         tall_m3u8 = EXCLUDED.tall_m3u8,
         square_file = EXCLUDED.square_file,
         tall_file = EXCLUDED.tall_file,
         checked_at = NOW(),
         updated_at = NOW()`,
      [albumId, result.appleAlbumId, result.squareM3u8, result.tallM3u8, nextSquareFile, nextTallFile]
    );

    if (squareChanged && cached?.square_file) await unlinkMotionFileSafe(cached.square_file);
    if (tallChanged && cached?.tall_file) await unlinkMotionFileSafe(cached.tall_file);

    return {
      album_id: albumId,
      status: 'ready',
      apple_album_id: result.appleAlbumId,
      square_m3u8: result.squareM3u8,
      tall_m3u8: result.tallM3u8,
      square_file: nextSquareFile,
      tall_file: nextTallFile,
    };
  })();

  const entry = { promise, force: Boolean(force), allowExternal: Boolean(allowExternal) };
  if (allowExternal) {
    inFlightLookups.set(albumId, entry);
  }
  try {
    return await promise;
  } finally {
    if (inFlightLookups.get(albumId) === entry) {
      inFlightLookups.delete(albumId);
    }
  }
}

/**
 * Returns metadata about whether an album has a cached/available Apple Music animated cover.
 * Ensures the primary square MP4 is cached on disk when found so playback starts cleanly.
 */
export async function getAlbumMotionMeta(albumId, { fetchImpl = fetch, refresh = false, allowExternal = true } = {}) {
  const id = Number(albumId);
  if (!Number.isSafeInteger(id) || id <= 0) {
    return { available: false, squareUrl: null, tallUrl: null };
  }

  const record = await lookupAndPersistAlbum(id, { fetchImpl, force: refresh, allowExternal });
  if (!record || record.status !== 'ready') {
    return { available: false, squareUrl: null, tallUrl: null };
  }

  let hasSquare = false;
  if (record.square_m3u8) {
    if (allowExternal) {
      try {
        const cached = await ensureVariantCached(id, 'square', record.square_m3u8, record.square_file, fetchImpl);
        hasSquare = Boolean(cached?.filePath);
      } catch {
        hasSquare = false;
      }
    } else if (record.square_file) {
      hasSquare = Boolean(await resolveCachedMotionFile(record.square_file));
    }
  }

  const hasTall = allowExternal
    ? Boolean(record.tall_m3u8)
    : Boolean(record.tall_file && (await resolveCachedMotionFile(record.tall_file)));
  if (!hasSquare && !hasTall) {
    return { available: false, squareUrl: null, tallUrl: null };
  }

  return {
    available: true,
    squareUrl: hasSquare ? `/api/cover/album/${id}/motion.mp4?variant=square` : null,
    tallUrl: hasTall ? `/api/cover/album/${id}/motion.mp4?variant=tall` : null,
  };
}

/**
 * Resolves the local cached MP4 file for an album's animated cover (`square` or `tall`).
 * Lazily downloads & caches the requested variant on first access when allowed.
 */
export async function resolveAlbumMotionFile(albumId, { variant = 'square', fetchImpl = fetch, allowExternal = true } = {}) {
  const id = Number(albumId);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const safeVariant = variant === 'tall' ? 'tall' : 'square';

  const record = await lookupAndPersistAlbum(id, { fetchImpl, allowExternal });
  if (!record || record.status !== 'ready') return null;

  const m3u8Url = safeVariant === 'tall'
    ? (record.tall_m3u8 || record.square_m3u8)
    : (record.square_m3u8 || record.tall_m3u8);
  const actualVariant = (safeVariant === 'tall' && record.tall_m3u8) || !record.square_m3u8 ? 'tall' : 'square';
  const existingFile = actualVariant === 'tall' ? record.tall_file : record.square_file;

  if (!m3u8Url) return null;

  // If the album is already marked 'ready' in DB (discovered by an authenticated request),
  // allow serving/caching its persisted Apple m3u8 even from unauthenticated <video> tags.
  try {
    const cached = await ensureVariantCached(id, actualVariant, m3u8Url, existingFile, fetchImpl);
    return cached?.filePath || null;
  } catch {
    return null;
  }
}

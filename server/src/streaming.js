import fs from 'fs';
import { Transform } from 'node:stream';
import { isWithinRoot } from './paths.js';
import { streamOpened, streamClosed, recordTranscodeRequest } from './metrics.js';
import {
  resolveTranscodePlan,
  buildCacheKey,
  openTranscodeCache,
  ensureCachedTranscode,
  createLiveTranscodeStream,
  estimateTranscodedBytes,
  getTranscodeCapabilities,
} from './transcode.js';

export const MIME_TYPES = {
  mp3: 'audio/mpeg',
  flac: 'audio/flac',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  wma: 'audio/x-ms-wma',
  opus: 'audio/ogg',
};

const FLAC_MAGIC = Buffer.from('fLaC', 'ascii');
const FLAC_BLOCK_PICTURE = 6;
const FLAC_BLOCK_PADDING = 1;
const MAX_FLAC_METADATA_BLOCKS = 128;

export function contentTypeFor(format) {
  const f = (format || 'mp3').toLowerCase();
  return MIME_TYPES[f] || 'audio/mpeg';
}

/**
 * Finds byte offsets of FLAC METADATA_BLOCK_PICTURE headers whose MIME length is 0.
 * Chromium/Electron/FFmpeg demuxers reject FLAC streams with empty PICTURE MIME types;
 * rewriting the block type byte (6 -> 1 PADDING, preserving the is-last bit) on the fly
 * keeps file size, Content-Length, and Range byte offsets identical to disk.
 */
export async function findEmptyMimeFlacPictureOffsets(filePath, fileSize) {
  if (fileSize < 12) return [];
  let handle;
  try {
    handle = await fs.promises.open(filePath, 'r');
    const magic = Buffer.allocUnsafe(4);
    const { bytesRead: mRead } = await handle.read(magic, 0, 4, 0);
    if (mRead !== 4 || !magic.equals(FLAC_MAGIC)) return [];

    const offsets = [];
    const header = Buffer.allocUnsafe(4);
    const picHeader = Buffer.allocUnsafe(8);
    let cursor = 4;

    for (let i = 0; i < MAX_FLAC_METADATA_BLOCKS && cursor + 4 <= fileSize; i++) {
      const { bytesRead: hRead } = await handle.read(header, 0, 4, cursor);
      if (hRead !== 4) break;

      const isLast = (header[0] & 0x80) !== 0;
      const blockType = header[0] & 0x7f;
      const blockLen = (header[1] << 16) | (header[2] << 8) | header[3];
      if (blockType === 127 || (i === 0 && (blockType !== 0 || blockLen !== 34)) || cursor + 4 + blockLen > fileSize) {
        break;
      }

      if (blockType === FLAC_BLOCK_PICTURE && blockLen >= 8) {
        const { bytesRead: pRead } = await handle.read(picHeader, 0, 8, cursor + 4);
        if (pRead === 8 && picHeader.readUInt32BE(4) === 0) {
          offsets.push(cursor);
        }
      }

      cursor += 4 + blockLen;
      if (isLast) break;
    }
    return offsets;
  } catch {
    return [];
  } finally {
    await handle?.close().catch(() => {});
  }
}

function createAudioReadStream(filePath, { start, end }, patchOffsets, fileHandle = null) {
  const streamOpts = fileHandle
    ? { ...(start !== undefined ? { start, end } : {}), autoClose: true }
    : (start !== undefined ? { start, end } : undefined);
  const fileStream = fileHandle
    ? fileHandle.createReadStream(streamOpts)
    : fs.createReadStream(filePath, streamOpts);
  const streamStart = start ?? 0;
  const streamEnd = end ?? Infinity;
  const relevant = patchOffsets.filter(off => off >= streamStart && off <= streamEnd);
  if (relevant.length === 0) return fileStream;

  let pos = streamStart;
  const patcher = new Transform({
    transform(chunk, _encoding, callback) {
      const chunkStart = pos;
      const chunkEnd = pos + chunk.length;
      pos = chunkEnd;
      let out = chunk;
      for (const off of relevant) {
        if (off >= chunkStart && off < chunkEnd) {
          if (out === chunk) out = Buffer.from(chunk);
          const idx = off - chunkStart;
          out[idx] = (out[idx] & 0x80) | FLAC_BLOCK_PADDING;
        }
      }
      callback(null, out);
    },
  });

  fileStream.on('error', err => patcher.destroy(err));
  patcher.on('close', () => {
    if (!fileStream.destroyed) fileStream.destroy();
  });
  return fileStream.pipe(patcher);
}

function isDisconnected(req, reply) {
  return Boolean(
    req?.raw?.aborted
    || req?.raw?.destroyed
    || reply?.raw?.destroyed
    || reply?.raw?.closed
    || reply?.raw?.writableEnded
  );
}

export function pipeWithTracking(fileStream, res) {
  if (!res || res.destroyed || res.closed || res.writableEnded) {
    if (fileStream && !fileStream.destroyed) {
      fileStream.destroy();
    }
    return;
  }
  streamOpened();
  let bytes = 0;
  let done = false;
  fileStream.on('data', (chunk) => {
    bytes += chunk.length;
  });
  const finish = () => {
    if (done) return;
    done = true;
    streamClosed(bytes);
    if (!fileStream.destroyed) {
      fileStream.destroy();
    }
  };
  res.on('finish', finish);
  res.on('close', finish);
  res.on('error', finish);
  fileStream.on('error', () => {
    finish();
    if (!res.destroyed) {
      res.destroy();
    }
  });
  fileStream.pipe(res);
}

/**
 * Parses a Range header against a file size.
 * Returns null when no (usable) range was requested, { start, end } for a valid
 * range, or { invalid: true } when the range cannot be satisfied.
 * Only the first range of a multi-range request is honoured.
 */
export function parseRange(header, size) {
  if (!header || !header.startsWith('bytes=')) return null;
  const first = header.slice(6).split(',')[0].trim();
  const m = first.match(/^(\d*)-(\d*)$/);
  if (!m || (m[1] === '' && m[2] === '')) return null;

  let start;
  let end;
  if (m[1] === '') {
    const suffix = parseInt(m[2], 10);
    if (suffix === 0) return { invalid: true };
    start = Math.max(size - suffix, 0);
    end = size - 1;
  } else {
    start = parseInt(m[1], 10);
    end = m[2] === '' ? size - 1 : Math.min(parseInt(m[2], 10), size - 1);
  }
  if (start >= size || start > end) return { invalid: true };
  return { start, end };
}

async function resolveLibraryAudioFile(filePath) {
  const physical = await fs.promises.realpath(filePath);
  const root = await fs.promises.realpath(process.env.MUSIC_DIR);
  if (!isWithinRoot(root, physical)) return { error: 403 };
  const stat = await fs.promises.stat(physical);
  if (!stat.isFile()) return { error: 404 };
  return { physical, stat };
}

function mergeReplyHeaders(reply, explicitHeaders) {
  const merged = {};
  const seen = new Set();
  const base = typeof reply?.getHeaders === 'function' ? reply.getHeaders() : null;
  if (base && typeof base === 'object') {
    for (const [key, value] of Object.entries(base)) {
      if (value === undefined) continue;
      merged[key] = value;
      seen.add(key.toLowerCase());
    }
  }
  for (const [key, value] of Object.entries(explicitHeaders || {})) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    if (seen.has(lower)) {
      for (const existingKey of Object.keys(merged)) {
        if (existingKey.toLowerCase() === lower) {
          delete merged[existingKey];
        }
      }
    }
    merged[key] = value;
    seen.add(lower);
  }
  return merged;
}

export async function serveValidatedFile(req, reply, filePath, fileSize, format, extraHeaders = {}, { fileHandle = null } = {}) {
  let handleOwned = Boolean(fileHandle);
  try {
    const contentType = contentTypeFor(format);
    const range = parseRange(req.headers.range, fileSize);
    const isHead = req.method === 'HEAD';

    const patchOffsets = !fileHandle && !isHead && (format || '').toLowerCase() === 'flac' && (!range || !range.invalid)
      ? await findEmptyMimeFlacPictureOffsets(filePath, fileSize)
      : [];

    if (isDisconnected(req, reply)) {
      return;
    }

    reply.hijack();

    if (range?.invalid) {
      reply.raw.writeHead(416, mergeReplyHeaders(reply, { 'Content-Range': `bytes */${fileSize}`, 'Accept-Ranges': 'bytes' }));
      reply.raw.end();
      return;
    }

    if (range) {
      const { start, end } = range;
      reply.raw.writeHead(206, mergeReplyHeaders(reply, {
        'Content-Range': `bytes ${start}-${end}/${fileSize}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': end - start + 1,
        'Content-Type': contentType,
        'Cache-Control': 'private, no-store',
        ...extraHeaders,
      }));
      if (isHead) {
        reply.raw.end();
        return;
      }
      const stream = createAudioReadStream(filePath, { start, end }, patchOffsets, fileHandle);
      handleOwned = false;
      pipeWithTracking(stream, reply.raw);
      return;
    }

    reply.raw.writeHead(200, mergeReplyHeaders(reply, {
      'Content-Length': fileSize,
      'Content-Type': contentType,
      'Cache-Control': 'private, no-store',
      'Accept-Ranges': 'bytes',
      ...extraHeaders,
    }));
    if (isHead) {
      reply.raw.end();
      return;
    }
    const stream = createAudioReadStream(filePath, {}, patchOffsets, fileHandle);
    handleOwned = false;
    pipeWithTracking(stream, reply.raw);
  } finally {
    if (handleOwned && fileHandle) {
      await fileHandle.close().catch(() => {});
    }
  }
}

/**
 * Streams an audio file with HTTP Range support. Assumes the file exists.
 */
export async function sendAudioFile(req, reply, filePath, format) {
  let resolved;
  try {
    resolved = await resolveLibraryAudioFile(filePath);
  } catch {
    return reply.status(404).send({ error: 'Audio file not found' });
  }
  if (resolved.error === 403) return reply.status(403).send({ error: 'File outside music library' });
  if (resolved.error === 404) return reply.status(404).send({ error: 'Audio file not found' });

  return serveValidatedFile(req, reply, resolved.physical, resolved.stat.size, format);
}

function isPrefixRangeProbe(rangeHeader) {
  if (!rangeHeader || typeof rangeHeader !== 'string') return false;
  // Safari/iOS sends Range: bytes=0-1 (or tiny prefix) before deciding if media is seekable.
  return /^bytes=0-(?:[0-9]{1,4})$/.test(rangeHeader.trim());
}

/**
 * Streams a track either bit-for-bit or transcoded on the fly when requested by the client.
 * Uses hybrid strategy: serves cached files via HTTP 206 Range when present, otherwise streams
 * FFmpeg stdout immediately while tee-ing to the ephemeral LRU disk cache.
 */
export async function sendTrackAudio(req, reply, track, rawParams = {}, opts = {}) {
  let resolved;
  try {
    resolved = await resolveLibraryAudioFile(track.file_path);
  } catch {
    return reply.status(404).send({ error: 'Audio file not found' });
  }
  if (resolved.error === 403) return reply.status(403).send({ error: 'File outside music library' });
  if (resolved.error === 404) return reply.status(404).send({ error: 'Audio file not found' });

  const plan = resolveTranscodePlan(track, rawParams, opts);
  if (!plan.transcode) {
    if (plan.reason === 'smart_bypass') {
      recordTranscodeRequest(track.format || 'raw', 'bypass');
    }
    return serveValidatedFile(req, reply, resolved.physical, resolved.stat.size, track.format);
  }

  const transcodeHeaders = {
    'X-TuneCloud-Transcoded': '1',
    'X-TuneCloud-Format': plan.profile.format,
    'X-TuneCloud-Bitrate': String(plan.bitrate),
  };

  const cacheEnabled = getTranscodeCapabilities().cacheEnabled;
  const cacheKey = plan.timeOffset === 0
    ? buildCacheKey(track, resolved.physical, resolved.stat, plan)
    : null;

  // 1. Cache HIT (only for t = 0 requests) -> full HTTP 206 Range with exact Content-Length!
  if (cacheKey && cacheEnabled) {
    const cached = await openTranscodeCache(cacheKey, plan.profile);
    if (cached) {
      recordTranscodeRequest(plan.profile.format, 'cache_hit');
      return serveValidatedFile(
        req,
        reply,
        cached.path,
        cached.stat.size,
        plan.profile.format,
        {
          ...transcodeHeaders,
          'X-TuneCloud-Cache': 'hit',
        },
        { fileHandle: cached.handle }
      );
    }
  }

  const isHead = req.method === 'HEAD';
  if (isHead) {
    const est = estimateTranscodedBytes(track.duration, plan.bitrate, plan.timeOffset);
    if (isDisconnected(req, reply)) return;
    reply.hijack();
    reply.raw.writeHead(200, mergeReplyHeaders(reply, {
      'Content-Type': plan.profile.contentType,
      'Cache-Control': 'private, no-store',
      'Accept-Ranges': 'none',
      ...(est ? { 'Content-Length': est } : {}),
      ...transcodeHeaders,
    }));
    reply.raw.end();
    return;
  }

  const controller = new AbortController();
  const onDisconnect = () => {
    if (!reply.raw.writableEnded) controller.abort();
  };
  const detachDisconnect = () => {
    req.raw.off('aborted', onDisconnect);
    reply.raw.off('close', onDisconnect);
  };
  req.raw.on('aborted', onDisconnect);
  reply.raw.on('close', onDisconnect);

  if (isDisconnected(req, reply)) {
    detachDisconnect();
    return;
  }

  // 2. Safari/iOS prefix range probe (e.g. Range: bytes=0-1) on a cacheable track:
  // wait for single-flight transcode to finish into /tmp so we can return a real 206 Partial Content.
  if (cacheKey && cacheEnabled && isPrefixRangeProbe(req.headers.range)) {
    try {
      const cachedPath = await ensureCachedTranscode(resolved.physical, cacheKey, plan, controller.signal);
      if (controller.signal.aborted) {
        detachDisconnect();
        return;
      }
      if (cachedPath) {
        const cached = await openTranscodeCache(cacheKey, plan.profile);
        if (cached) {
          detachDisconnect();
          recordTranscodeRequest(plan.profile.format, 'cache_hit');
          return serveValidatedFile(
            req,
            reply,
            cached.path,
            cached.stat.size,
            plan.profile.format,
            {
              ...transcodeHeaders,
              'X-TuneCloud-Cache': 'hit',
            },
            { fileHandle: cached.handle }
          );
        }
      }
    } catch {
      if (controller.signal.aborted) {
        detachDisconnect();
        return;
      }
    }
  }

  // 3. Live on-the-fly transcode pipe (simultaneously tee-ing to cache when cacheKey && cacheEnabled).
  let live;
  try {
    live = await createLiveTranscodeStream(resolved.physical, plan, {
      cacheKey: cacheEnabled ? cacheKey : null,
      signal: controller.signal,
    });
  } catch (err) {
    detachDisconnect();
    if (controller.signal.aborted) return;
    req.log?.error({ err: err?.message }, 'Transcode failed to start');
    return reply.status(503).send({ error: 'Transcoding unavailable' });
  }

  recordTranscodeRequest(plan.profile.format, 'live');

  const responseHeaders = {
    'Content-Type': plan.profile.contentType,
    'Cache-Control': 'private, no-store',
    'Accept-Ranges': 'none',
    ...transcodeHeaders,
    'X-TuneCloud-Cache': cacheKey && cacheEnabled ? 'miss' : 'bypass',
  };

  if (plan.estimateContentLength) {
    // Do not set an inexact HTTP Content-Length on a chunked live pipe (VBR size mismatch breaks HTTP/1.1).
    const est = estimateTranscodedBytes(track.duration, plan.bitrate, plan.timeOffset);
    if (est) responseHeaders['X-Estimated-Content-Length'] = String(est);
  }

  if (isDisconnected(req, reply) || controller.signal.aborted) {
    live.abort();
    detachDisconnect();
    return;
  }

  reply.hijack();
  reply.raw.writeHead(200, mergeReplyHeaders(reply, responseHeaders));

  reply.raw.once('finish', detachDisconnect);
  reply.raw.once('close', detachDisconnect);
  reply.raw.once('error', detachDisconnect);

  pipeWithTracking(live.stream, reply.raw);
}

import zlib from 'zlib';

export const MAX_RESPONSE_BYTES = 8 * 1024 * 1024; // 8 MiB hard network cap
export const MAX_DECODED_BYTES = 16 * 1024 * 1024; // 16 MiB decompressed cap
export const MAX_LINES = 10000;
export const MAX_WORDS = 100000;
export const MAX_LINE_LENGTH = 16384;
export const DEFAULT_USER_AGENT = 'TuneCloud/1.0 (https://github.com/skippingclass/TuneCloud)';

/**
 * Streams a fetch response with strict timeout and byte cap.
 * Returns { ok, status, text, headers } or null on network/timeout/size error.
 */
export async function fetchTextSafe(url, {
  fetchImpl = globalThis.fetch,
  timeoutMs = 5000,
  maxBytes = MAX_RESPONSE_BYTES,
  method = 'GET',
  headers = {},
  body = undefined,
  redirect = 'error',
  signal = undefined,
} = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onExternalAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) {
      clearTimeout(timer);
      return null;
    }
    signal.addEventListener('abort', onExternalAbort, { once: true });
  }
  try {
    const res = await fetchImpl(url, {
      method,
      body,
      redirect,
      signal: controller.signal,
      headers: {
        'User-Agent': DEFAULT_USER_AGENT,
        ...headers,
      },
    });
    const contentLength = parseInt(res.headers?.get?.('content-length') || '', 10);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      await res.body?.cancel?.().catch(() => {});
      return null;
    }
    if (!res.ok) {
      await res.body?.cancel?.().catch(() => {});
      return { ok: false, status: res.status, text: '', headers: res.headers };
    }
    if (!res.body) {
      const text = await res.text();
      if (Buffer.byteLength(text, 'utf8') > maxBytes) return null;
      return { ok: true, status: res.status, text, headers: res.headers };
    }
    const chunks = [];
    let total = 0;
    for await (const chunk of res.body) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        controller.abort();
        return null;
      }
      chunks.push(buf);
    }
    return { ok: true, status: res.status, text: Buffer.concat(chunks).toString('utf8'), headers: res.headers };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onExternalAbort);
  }
}

export async function fetchJsonSafe(url, opts = {}) {
  const res = await fetchTextSafe(url, {
    ...opts,
    headers: { Accept: 'application/json', ...(opts.headers || {}) },
  });
  if (!res || !res.ok || !res.text) return null;
  try {
    return JSON.parse(res.text);
  } catch {
    return null;
  }
}

/**
 * Zlib decompression with strict maxOutputLength guard against decompression bombs.
 */
export function inflateSafe(buffer, maxOutputLength = MAX_DECODED_BYTES) {
  if (!buffer || buffer.length === 0) return null;
  const opts = { maxOutputLength };
  try {
    return zlib.inflateSync(buffer, opts);
  } catch {
    try {
      return zlib.gunzipSync(buffer, opts);
    } catch {
      try {
        return zlib.inflateRawSync(buffer, opts);
      } catch {
        try {
          const partial = zlib.inflateSync(buffer, { ...opts, finishFlush: zlib.constants.Z_SYNC_FLUSH });
          return partial && partial.length > 0 ? partial : null;
        } catch {
          return null;
        }
      }
    }
  }
}

export function formatLrcTimestamp(ms) {
  const safe = Math.max(0, Math.round(Number.isFinite(ms) ? ms : 0));
  const totalCentis = Math.round(safe / 10);
  const mins = Math.floor(totalCentis / 6000);
  const secs = Math.floor((totalCentis % 6000) / 100);
  const centis = totalCentis % 100;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(centis).padStart(2, '0')}`;
}

export function richLinesToLrc(richLines) {
  if (!Array.isArray(richLines) || richLines.length === 0) return '';
  const out = [];
  for (const line of richLines) {
    if (!line || !Number.isFinite(line.startMs)) continue;
    const text = String(line.text || '').replace(/\r?\n+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    out.push(`[${formatLrcTimestamp(line.startMs)}]${text}`);
  }
  return out.join('\n');
}

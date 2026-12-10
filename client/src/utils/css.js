/**
 * Validates URLs for safe rendering in media/image tags and escapes them for CSS `url("...")`.
 */
const SAFE_RASTER_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|jpg|webp|gif|avif);base64,[A-Za-z0-9+/=]+$/i;

export function safeDisplayUrl(raw, { allowDataImage = false } = {}) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\u0000-\u001F\u007F]/.test(trimmed)) return null;
  if (trimmed.startsWith('/')) {
    return trimmed.startsWith('//') ? null : trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'blob:') {
      return parsed.href;
    }
    if (allowDataImage && SAFE_RASTER_DATA_IMAGE_RE.test(trimmed)) {
      return trimmed;
    }
    return null;
  } catch {
    return null;
  }
}

export function cssUrl(raw) {
  const safe = safeDisplayUrl(raw, { allowDataImage: true });
  if (!safe) return 'none';
  const escaped = safe.replace(/["\\\n\r\f]/g, (ch) => `\\${ch.codePointAt(0).toString(16)} `);
  return `url("${escaped}")`;
}

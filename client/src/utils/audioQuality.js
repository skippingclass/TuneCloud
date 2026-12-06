const STORAGE_KEY = 'tunecloud-audio-quality';

export const AUDIO_QUALITY_MODES = Object.freeze([
  { id: 'original', label: 'Original', description: 'Bit-perfect source file' },
  { id: 'transcode', label: 'Transcode', description: 'Compress on the fly' },
]);

export const AUDIO_BITRATE_OPTIONS = Object.freeze([64, 96, 128, 160, 192, 256, 320]);

export const AUDIO_FORMAT_OPTIONS = Object.freeze([
  { id: 'auto', label: 'Auto' },
  { id: 'opus', label: 'Opus' },
  { id: 'aac', label: 'AAC' },
  { id: 'mp3', label: 'MP3' },
]);

const LEGACY_PRESET_BITRATES = Object.freeze({
  high: 256,
  balanced: 160,
  saver: 96,
});

const LOSSLESS_FORMATS = new Set(['flac', 'wav', 'alac', 'aiff', 'pcm']);
const BROWSER_UNPLAYABLE_FORMATS = new Set(['wma']);
const FORMAT_ALIASES = Object.freeze({
  opus: 'opus',
  ogg: 'opus',
  aac: 'aac',
  m4a: 'aac',
  mp4: 'aac',
  mp3: 'mp3',
  mpeg: 'mp3',
});

export const DEFAULT_AUDIO_QUALITY = Object.freeze({
  mode: 'original',
  bitrate: 160,
  format: 'auto',
});

const listeners = new Set();

export function onAudioQualityChanged(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function emitQualityChanged(next) {
  listeners.forEach((fn) => {
    try { fn(next); } catch {}
  });
}

export function clampBitrateForFormat(bitrate, format) {
  const n = Number(bitrate) || 160;
  const choices = format === 'opus'
    ? AUDIO_BITRATE_OPTIONS.filter((b) => b >= 64 && b <= 256)
    : AUDIO_BITRATE_OPTIONS.filter((b) => b >= 96 && b <= 320);
  let best = choices[0];
  let bestDiff = Math.abs(n - best);
  for (const c of choices) {
    const diff = Math.abs(n - c);
    if (diff < bestDiff) {
      best = c;
      bestDiff = diff;
    }
  }
  return best;
}

export function normalizeAudioQuality(raw) {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_AUDIO_QUALITY };

  const rawMode = String(raw.mode || '').trim().toLowerCase();
  const isLegacyTranscode = rawMode === 'custom' || Object.prototype.hasOwnProperty.call(LEGACY_PRESET_BITRATES, rawMode);
  const mode = rawMode === 'transcode' || isLegacyTranscode ? 'transcode' : 'original';

  const validFormats = new Set(AUDIO_FORMAT_OPTIONS.map((f) => f.id));
  const format = validFormats.has(raw.format) ? raw.format : 'auto';

  const legacyBitrate = LEGACY_PRESET_BITRATES[rawMode];
  const rawBitrate = Number(raw.bitrate);
  let bitrate = AUDIO_BITRATE_OPTIONS.includes(rawBitrate)
    ? rawBitrate
    : (legacyBitrate || DEFAULT_AUDIO_QUALITY.bitrate);

  if (format !== 'auto') {
    bitrate = clampBitrateForFormat(bitrate, format);
  }

  return { mode, bitrate, format };
}

export function readAudioQuality() {
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_AUDIO_QUALITY };
    const saved = localStorage.getItem(STORAGE_KEY);
    if (!saved) return { ...DEFAULT_AUDIO_QUALITY };
    return normalizeAudioQuality(JSON.parse(saved));
  } catch {
    return { ...DEFAULT_AUDIO_QUALITY };
  }
}

export function saveAudioQuality(next) {
  const normalized = normalizeAudioQuality(next);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
    }
  } catch {}
  emitQualityChanged(normalized);
  return normalized;
}

const cachedAutoFormats = new Map();

export function detectBrowserAudioFormat(supportedFormats = ['opus', 'aac', 'mp3'], probeAudio = null) {
  const allowed = Array.isArray(supportedFormats) && supportedFormats.length > 0
    ? supportedFormats
    : ['opus', 'aac', 'mp3'];
  const cacheKey = allowed.join(',');

  if (!probeAudio && cachedAutoFormats.has(cacheKey)) {
    return cachedAutoFormats.get(cacheKey);
  }

  let audio = probeAudio;
  if (!audio && typeof document !== 'undefined' && typeof document.createElement === 'function') {
    try {
      audio = document.createElement('audio');
    } catch {}
  }

  let detected = 'mp3';
  if (audio && typeof audio.canPlayType === 'function') {
    if (allowed.includes('opus') && audio.canPlayType('audio/ogg; codecs="opus"') !== '') {
      detected = 'opus';
    } else if (
      allowed.includes('aac') &&
      (audio.canPlayType('audio/aac') !== '' || audio.canPlayType('audio/mp4; codecs="mp4a.40.2"') !== '')
    ) {
      detected = 'aac';
    } else if (allowed.includes('mp3')) {
      detected = 'mp3';
    } else {
      detected = allowed[0];
    }
  } else {
    detected = allowed.includes('opus') ? 'opus' : allowed[0];
  }

  if (!probeAudio) cachedAutoFormats.set(cacheKey, detected);
  return detected;
}

export function sourceBitrateKbps(rawBitrate) {
  const n = Number(rawBitrate);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n > 10000 ? Math.round(n / 1000) : Math.round(n);
}

/**
 * Resolves the effective streaming profile for a given track and user quality preference.
 * Mirrors the server's smart-bypass rules so the client sends zero extra query parameters
 * for Original mode or already-efficient lossy files.
 */
export function resolveTrackStreamProfile(track, quality, capabilities, probeAudio = null) {
  const srcFormat = String(track?.format || '').trim().toLowerCase();
  const srcKbps = sourceBitrateKbps(track?.bitrate);
  const capsEnabled = capabilities?.enabled === true;
  const supportedFormats = Array.isArray(capabilities?.formats) && capabilities.formats.length > 0
    ? capabilities.formats
    : ['opus', 'aac', 'mp3'];

  if (!track || !capsEnabled) {
    return {
      transcoded: false,
      bypassed: false,
      autoFallback: false,
      sourceFormat: srcFormat,
      sourceBitrate: srcKbps,
      format: srcFormat || null,
      bitrate: srcKbps,
      params: null,
    };
  }

  const normalized = normalizeAudioQuality(quality);
  const isUnplayable = BROWSER_UNPLAYABLE_FORMATS.has(srcFormat);

  // Even in Original mode, auto-transcode formats browsers cannot natively decode (e.g. .wma).
  if (normalized.mode === 'original') {
    if (!isUnplayable) {
      return {
        transcoded: false,
        bypassed: false,
        autoFallback: false,
        sourceFormat: srcFormat,
        sourceBitrate: srcKbps,
        format: srcFormat || null,
        bitrate: srcKbps,
        params: null,
      };
    }
    const fallbackFormat = detectBrowserAudioFormat(supportedFormats, probeAudio);
    const fallbackBitrate = clampBitrateForFormat(srcKbps > 0 ? Math.min(srcKbps, 256) : 192, fallbackFormat);
    return {
      transcoded: true,
      bypassed: false,
      autoFallback: true,
      sourceFormat: srcFormat,
      sourceBitrate: srcKbps,
      format: fallbackFormat,
      bitrate: fallbackBitrate,
      params: { format: fallbackFormat, bitrate: fallbackBitrate },
    };
  }

  const chosenFormat = normalized.format === 'auto'
    ? detectBrowserAudioFormat(supportedFormats, probeAudio)
    : (supportedFormats.includes(normalized.format) ? normalized.format : detectBrowserAudioFormat(supportedFormats, probeAudio));

  let targetBitrate = clampBitrateForFormat(normalized.bitrate || 160, chosenFormat);
  const isLossless = LOSSLESS_FORMATS.has(srcFormat);
  const srcAlias = FORMAT_ALIASES[srcFormat] || srcFormat;
  const formatExplicit = normalized.format !== 'auto';
  const formatMatches = srcAlias === chosenFormat;

  if (!isLossless && !isUnplayable) {
    const canKeepFormat = !formatExplicit || formatMatches;
    if (canKeepFormat && srcKbps > 0 && srcKbps <= Math.round(targetBitrate * 1.1)) {
      return {
        transcoded: false,
        bypassed: true,
        autoFallback: false,
        sourceFormat: srcFormat,
        sourceBitrate: srcKbps,
        format: srcFormat || null,
        bitrate: srcKbps,
        params: null,
      };
    }
    if (srcKbps > 0 && targetBitrate > srcKbps) {
      targetBitrate = clampBitrateForFormat(srcKbps, chosenFormat);
    }
  }

  return {
    transcoded: true,
    bypassed: false,
    autoFallback: false,
    sourceFormat: srcFormat,
    sourceBitrate: srcKbps,
    format: chosenFormat,
    bitrate: targetBitrate,
    params: { format: chosenFormat, bitrate: targetBitrate },
  };
}

export function formatBytesCompact(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

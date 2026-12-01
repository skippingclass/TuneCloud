import { isCreditOrNotice } from './filter.js';
import { MAX_DECODED_BYTES } from './limits.js';
import { parseTtml } from './ttml.js';

const LINE_STAMP_PREFIX_RE = /^((?:\[\d+:\d{2}(?:[.:]\d{1,3})?\])+)(.*)$/;
const SINGLE_STAMP_RE = /\[\d+:(\d{2})(?:[.:]\d{1,3})?\]/g;
const WORD_STAMP_RE = /<\d+:\d{2}(?:[.:]\d{1,3})?>/g;

/**
 * Cleans LRC text: removes BOM, strips credit/section-header lines (e.g. "作词：...", "[Verse 1]"),
 * and returns clean line LRC (plus optional enhanced LRC if inline word timestamps exist), or null if unsynced.
 */
export function filterSyncedLrc(rawText) {
  if (typeof rawText !== 'string') return null;
  if (Buffer.byteLength(rawText, 'utf8') > MAX_DECODED_BYTES) return null;
  const cleanedRaw = rawText.replace(/^\uFEFF/, '').trim();
  if (!cleanedRaw) return null;

  const keptLineLrc = [];
  const keptEnhancedLrc = [];
  let hasTimedText = false;
  let hasWordStamps = false;

  for (const rawLine of cleanedRaw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    // Preserve [offset:...] metadata tags
    if (/^\[offset:\s*[+-]?\d+\s*\]$/i.test(line)) {
      keptLineLrc.push(line);
      keptEnhancedLrc.push(line);
      continue;
    }

    const match = line.match(LINE_STAMP_PREFIX_RE);
    if (!match) continue;

    const prefix = match[1];
    const validStamps = [...prefix.matchAll(SINGLE_STAMP_RE)].some((m) => Number(m[1]) < 60);
    if (!validStamps) continue;

    const rawBody = match[2].trim();
    const plainBody = rawBody.replace(WORD_STAMP_RE, '').trim();
    if (!plainBody) continue;
    if (isCreditOrNotice(plainBody)) continue;

    hasTimedText = true;
    keptLineLrc.push(`${prefix}${plainBody}`);
    if (WORD_STAMP_RE.test(rawBody)) {
      hasWordStamps = true;
    }
    WORD_STAMP_RE.lastIndex = 0;
    keptEnhancedLrc.push(`${prefix}${rawBody}`);
  }

  if (!hasTimedText) return null;
  return {
    lyrics: keptLineLrc.join('\n'),
    enhancedLyrics: hasWordStamps ? keptEnhancedLrc.join('\n') : null,
  };
}

/**
 * Parses arbitrary imported or local lyrics content (TTML, synced/enhanced LRC, or plain text).
 */
export function parseImportedLyrics(rawContent, { source = 'imported', durationMs = 0 } = {}) {
  const content = String(rawContent || '').replace(/^\uFEFF/, '').trim();
  if (!content) return null;
  if (Buffer.byteLength(content, 'utf8') > MAX_DECODED_BYTES) return null;

  // 1. TTML
  if (/<(?:[\w-]+:)?tt\b/i.test(content)) {
    const ttml = parseTtml(content, durationMs);
    if (!ttml) return null;
    return {
      ...ttml,
      source,
    };
  }

  // 2. Synced / Enhanced LRC
  const lrc = filterSyncedLrc(content);
  if (lrc) {
    const out = {
      synced: true,
      type: lrc.enhancedLyrics ? 'syllable' : 'line',
      lyrics: lrc.lyrics,
      source,
    };
    if (lrc.enhancedLyrics) out.enhancedLyrics = lrc.enhancedLyrics;
    return out;
  }

  // 3. Plain text fallback
  const plainLines = content.split(/\r?\n/).map((l) => l.trimEnd()).filter((l, i, arr) => l.trim() || (i > 0 && arr[i - 1].trim()));
  const plainText = plainLines.join('\n').trim();
  if (!plainText) return null;
  return {
    synced: false,
    type: 'plain',
    lyrics: plainText,
    source,
  };
}

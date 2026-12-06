// Ported from plasma_lrc/src/parsers/krcparser.cpp (KuGou KRC XOR+zlib word-synced format)
import { isCreditOrNotice } from './filter.js';
import { inflateSafe, MAX_DECODED_BYTES, MAX_LINE_LENGTH, MAX_LINES, MAX_RESPONSE_BYTES } from './limits.js';
import { applyTokenSpacing } from './punctuation.js';
import { escapeXml, formatSeconds, parseTtml } from './ttml.js';

const KRC_XOR_KEY = Uint8Array.from([
  0x40, 0x47, 0x61, 0x77, 0x5e, 0x32, 0x74, 0x47,
  0x51, 0x36, 0x31, 0x2d, 0xce, 0xd2, 0x6e, 0x69,
]);

const LINE_RE = /^\[(\d+),(\d+)\](.*)$/;
const WORD_RE = /<(\d+),(\d+)(?:,\d+)?>([^<]*)/g;

export function decodeKrc(rawOrBase64) {
  if (!rawOrBase64) return '';
  const inputBuf = Buffer.isBuffer(rawOrBase64) ? rawOrBase64 : Buffer.from(String(rawOrBase64), 'utf8');
  if (inputBuf.length === 0 || inputBuf.length > MAX_RESPONSE_BYTES) return '';

  const startsWithMagic = (buf) => buf.length >= 4
    && buf[0] === 0x6b && buf[1] === 0x72 && buf[2] === 0x63 && buf[3] === 0x31; // "krc1"

  let data;
  if (!startsWithMagic(inputBuf)) {
    data = Buffer.from(inputBuf.toString('utf8').trim(), 'base64');
  } else {
    data = inputBuf;
  }

  if (startsWithMagic(data)) {
    data = data.subarray(4);
  }
  if (data.length === 0) return '';

  const decrypted = Buffer.allocUnsafe(data.length);
  for (let i = 0; i < data.length; i++) {
    decrypted[i] = data[i] ^ KRC_XOR_KEY[i % 16];
  }

  const inflated = inflateSafe(decrypted, MAX_DECODED_BYTES);
  if (!inflated || inflated.length === 0) return '';
  return inflated.toString('utf8');
}

export function krcToTtml(krcText) {
  const raw = String(krcText || '');
  if (!raw) return '';
  if (Buffer.byteLength(raw, 'utf8') > MAX_DECODED_BYTES) return '';

  const lines = raw.split(/\r?\n/);
  if (lines.length > MAX_LINES) return '';

  let offset = 0;
  const paragraphs = [];

  for (const rawLine of lines) {
    if (rawLine.length > MAX_LINE_LENGTH) return '';
    const line = rawLine.trim();
    const offM = line.match(/^\[offset:([+-]?\d+)\]$/i);
    if (offM) {
      const parsed = Number(offM[1]);
      if (Number.isSafeInteger(parsed)) offset = parsed;
      continue;
    }
    const m = line.match(LINE_RE);
    if (!m) continue;

    const rawLineStart = Number(m[1]);
    const lineDur = Number(m[2]);
    if (!Number.isSafeInteger(rawLineStart) || !Number.isSafeInteger(lineDur)) continue;
    const lineStart = Math.max(0, rawLineStart + offset);
    const lineEnd = lineStart + Math.max(0, lineDur);
    const rest = m[3];

    const tokens = [];
    WORD_RE.lastIndex = 0;
    let wm;
    while ((wm = WORD_RE.exec(rest)) !== null) {
      const offset = Number(wm[1]);
      const dur = Number(wm[2]);
      const wordText = wm[3];
      if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(dur) || !wordText.trim()) continue;
      tokens.push({
        startMs: lineStart + offset,
        endMs: lineStart + offset + Math.max(0, dur),
        text: wordText,
      });
    }

    if (tokens.length === 0) continue;
    const fullText = tokens.map((t) => t.text).join('');
    if (isCreditOrNotice(fullText)) continue;

    applyTokenSpacing(tokens);

    const firstT = tokens[0].text.trim();
    const lastT = tokens[tokens.length - 1].text.trim();
    const wholeLineBg = (firstT.startsWith('(') || firstT.startsWith('\uFF08'))
      && (lastT.endsWith(')') || lastT.endsWith('\uFF09'));

    const spans = [];
    let inBgSpan = false;
    for (const tok of tokens) {
      const tokTrimmed = tok.text.trim();
      const openBg = !wholeLineBg && !inBgSpan && (tokTrimmed.startsWith('(') || tokTrimmed.startsWith('\uFF08'));
      if (openBg) {
        inBgSpan = true;
        spans.push('<span ttm:role="x-bg">');
      }
      spans.push(`<span begin="${formatSeconds(tok.startMs)}" end="${formatSeconds(tok.endMs)}">${escapeXml(tok.text)}</span>`);
      const closeBg = inBgSpan && (tokTrimmed.endsWith(')') || tokTrimmed.endsWith('\uFF09'));
      if (closeBg) {
        inBgSpan = false;
        spans.push('</span>');
      }
    }
    if (inBgSpan) spans.push('</span>');

    if (spans.length > 0) {
      const roleAttr = wholeLineBg ? ' ttm:role="x-bg"' : '';
      paragraphs.push(`<p${roleAttr} begin="${formatSeconds(lineStart)}" end="${formatSeconds(lineEnd)}">${spans.join('')}</p>`);
    }
  }

  if (paragraphs.length === 0) return '';
  return `<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" itunes:timing="word"><body><div>${paragraphs.join('')}</div></body></tt>`;
}

export function parseKrc(rawOrBase64, trackDurationMs = 0) {
  const decoded = decodeKrc(rawOrBase64);
  if (!decoded) return null;
  const ttml = krcToTtml(decoded);
  if (!ttml) return null;
  return parseTtml(ttml, trackDurationMs);
}

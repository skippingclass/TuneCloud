// Ported 1:1 from plasma_lrc/src/parsers/qrcdecoder.cpp (QQ Music QRC 3DES + zlib format)
import { isCreditOrNotice } from './filter.js';
import { inflateSafe, MAX_DECODED_BYTES, MAX_LINE_LENGTH, MAX_LINES, MAX_RESPONSE_BYTES } from './limits.js';
import { applyTokenSpacing } from './punctuation.js';
import { escapeXml, formatSeconds, parseTtml } from './ttml.js';

const QRC_KEY = Buffer.from('!@#)(*$%123ZXC!@!@#)(NHL', 'ascii');
const SHIFTS = [1, 1, 2, 2, 2, 2, 2, 2, 1, 2, 2, 2, 2, 2, 2, 1];
const KEY_C = [
  56, 48, 40, 32, 24, 16, 8, 0, 57, 49, 41, 33, 25, 17, 9, 1, 58, 50, 42, 34, 26, 18, 10, 2, 59, 51, 43, 35,
];
const KEY_D = [
  62, 54, 46, 38, 30, 22, 14, 6, 61, 53, 45, 37, 29, 21, 13, 5, 60, 52, 44, 36, 28, 20, 12, 4, 27, 19, 11, 3,
];
const KEY_COMP = [
  13, 16, 10, 23, 0, 4, 2, 27, 14, 5, 20, 9, 22, 18, 11, 3, 25, 7, 15, 6, 26, 19, 12, 1,
  40, 51, 30, 36, 46, 54, 29, 39, 50, 44, 32, 47, 43, 48, 38, 55, 33, 52, 45, 41, 49, 35, 28, 31,
];
const IPL = [
  57, 49, 41, 33, 25, 17, 9, 1, 59, 51, 43, 35, 27, 19, 11, 3,
  61, 53, 45, 37, 29, 21, 13, 5, 63, 55, 47, 39, 31, 23, 15, 7,
];
const IPR = [
  56, 48, 40, 32, 24, 16, 8, 0, 58, 50, 42, 34, 26, 18, 10, 2,
  60, 52, 44, 36, 28, 20, 12, 4, 62, 54, 46, 38, 30, 22, 14, 6,
];
const PPAIRS = [
  [15, 0], [6, 1], [19, 2], [20, 3], [28, 4], [11, 5], [27, 6], [16, 7],
  [0, 8], [14, 9], [22, 10], [25, 11], [4, 12], [17, 13], [30, 14], [9, 15],
  [1, 16], [7, 17], [23, 18], [13, 19], [31, 20], [26, 21], [2, 22], [8, 23],
  [18, 24], [12, 25], [29, 26], [5, 27], [21, 28], [10, 29], [3, 30], [24, 31],
];
const INV_ORDER = [3, 2, 1, 0, 7, 6, 5, 4];
const SBOX = [
  [14,4,13,1,2,15,11,8,3,10,6,12,5,9,0,7,0,15,7,4,14,2,13,1,10,6,12,11,9,5,3,8,4,1,14,8,13,6,2,11,15,12,9,7,3,10,5,0,15,12,8,2,4,9,1,7,5,11,3,14,10,0,6,13],
  [15,1,8,14,6,11,3,4,9,7,2,13,12,0,5,10,3,13,4,7,15,2,8,15,12,0,1,10,6,9,11,5,0,14,7,11,10,4,13,1,5,8,12,6,9,3,2,15,13,8,10,1,3,15,4,2,11,6,7,12,0,5,14,9],
  [10,0,9,14,6,3,15,5,1,13,12,7,11,4,2,8,13,7,0,9,3,4,6,10,2,8,5,14,12,11,15,1,13,6,4,9,8,15,3,0,11,1,2,12,5,10,14,7,1,10,13,0,6,9,8,7,4,15,14,3,11,5,2,12],
  [7,13,14,3,0,6,9,10,1,2,8,5,11,12,4,15,13,8,11,5,6,15,0,3,4,7,2,12,1,10,14,9,10,6,9,0,12,11,7,13,15,1,3,14,5,2,8,4,3,15,0,6,10,10,13,8,9,4,5,11,12,7,2,14],
  [2,12,4,1,7,10,11,6,8,5,3,15,13,0,14,9,14,11,2,12,4,7,13,1,5,0,15,10,3,9,8,6,4,2,1,11,10,13,7,8,15,9,12,5,6,3,0,14,11,8,12,7,1,14,2,13,6,15,0,9,10,4,5,3],
  [12,1,10,15,9,2,6,8,0,13,3,4,14,7,5,11,10,15,4,2,7,12,9,5,6,1,13,14,0,11,3,8,9,14,15,5,2,8,12,3,7,0,4,10,1,13,11,6,4,3,2,12,9,5,15,10,11,14,1,7,6,0,8,13],
  [4,11,2,14,15,0,8,13,3,12,9,7,5,10,6,1,13,0,11,7,4,9,1,10,14,3,5,12,2,15,8,6,1,4,11,13,12,3,7,14,10,15,6,8,0,5,9,2,6,11,13,8,1,4,10,7,9,5,0,15,14,2,3,12],
  [13,2,8,4,6,15,11,1,10,9,3,14,5,0,12,7,1,15,13,8,10,3,7,4,12,5,6,11,0,14,9,2,7,11,4,1,9,12,14,2,0,6,10,13,15,3,5,8,2,1,14,7,4,10,8,13,15,12,9,0,3,5,6,11],
];

function bitNum(bytes, baseOffset, b, c) {
  const index = baseOffset + Math.floor(b / 32) * 4 + 3 - Math.floor((b % 32) / 8);
  return (((bytes[index] >>> (7 - (b % 8))) & 1) << c) >>> 0;
}

function bitR(value, b, c) {
  return (((value >>> (31 - b)) & 1) << c) >>> 0;
}

function bitL(value, b, c) {
  return (((value << b) & 0x80000000) >>> c) >>> 0;
}

function sboxBit(value) {
  return (value & 0x20) | ((value & 0x1f) >>> 1) | ((value & 1) << 4);
}

function donorSchedule(key, keyOffset, encrypt) {
  const schedule = Array.from({ length: 16 }, () => new Uint8Array(6));
  let c = 0;
  let d = 0;
  for (let i = 0; i < 28; i++) {
    c = (c | bitNum(key, keyOffset, KEY_C[i], 31 - i)) >>> 0;
    d = (d | bitNum(key, keyOffset, KEY_D[i], 31 - i)) >>> 0;
  }

  for (let round = 0; round < 16; round++) {
    const shift = SHIFTS[round];
    c = (((c << shift) | (c >>> (28 - shift))) & 0xfffffff0) >>> 0;
    d = (((d << shift) | (d >>> (28 - shift))) & 0xfffffff0) >>> 0;

    const target = encrypt ? round : 15 - round;
    for (let j = 0; j < 24; j++) {
      schedule[target][j >>> 3] |= bitR(c, KEY_COMP[j], 7 - (j & 7));
    }
    for (let j = 24; j < 48; j++) {
      schedule[target][j >>> 3] |= bitR(d, KEY_COMP[j] - 27, 7 - (j & 7));
    }
  }
  return schedule;
}

function donorF(state, key) {
  const t1 = (
    bitL(state, 31, 0) | ((state & 0xf0000000) >>> 1) | bitL(state, 4, 5) | bitL(state, 3, 6)
    | ((state & 0x0f000000) >>> 3) | bitL(state, 8, 11) | bitL(state, 7, 12) | ((state & 0x00f00000) >>> 5)
    | bitL(state, 12, 17) | bitL(state, 11, 18) | ((state & 0x000f0000) >>> 7) | bitL(state, 16, 23)
  ) >>> 0;

  const t2 = (
    bitL(state, 15, 0) | ((state & 0x0000f000) << 15) | bitL(state, 20, 5) | bitL(state, 19, 6)
    | ((state & 0x00000f00) << 13) | bitL(state, 24, 11) | bitL(state, 23, 12) | ((state & 0x000000f0) << 11)
    | bitL(state, 28, 17) | bitL(state, 27, 18) | ((state & 0x0000000f) << 9) | bitL(state, 0, 23)
  ) >>> 0;

  const b0 = ((t1 >>> 24) ^ key[0]) & 0xff;
  const b1 = ((t1 >>> 16) ^ key[1]) & 0xff;
  const b2 = ((t1 >>> 8) ^ key[2]) & 0xff;
  const b3 = ((t2 >>> 24) ^ key[3]) & 0xff;
  const b4 = ((t2 >>> 16) ^ key[4]) & 0xff;
  const b5 = ((t2 >>> 8) ^ key[5]) & 0xff;

  const boxed = (
    (SBOX[0][sboxBit(b0 >>> 2)] << 28)
    | (SBOX[1][sboxBit(((b0 & 3) << 4) | (b1 >>> 4))] << 24)
    | (SBOX[2][sboxBit(((b1 & 15) << 2) | (b2 >>> 6))] << 20)
    | (SBOX[3][sboxBit(b2 & 63)] << 16)
    | (SBOX[4][sboxBit(b3 >>> 2)] << 12)
    | (SBOX[5][sboxBit(((b3 & 3) << 4) | (b4 >>> 4))] << 8)
    | (SBOX[6][sboxBit(((b4 & 15) << 2) | (b5 >>> 6))] << 4)
    | (SBOX[7][sboxBit(b5 & 63)])
  ) >>> 0;

  let out = 0;
  for (let i = 0; i < 32; i++) {
    out = (out | bitL(boxed, PPAIRS[i][0], PPAIRS[i][1])) >>> 0;
  }
  return out;
}

function donorJoin(left, right, out, outOffset) {
  for (let k = 0; k < 8; k++) {
    const base = 7 - k;
    let v = 0;
    for (let t = 0; t < 4; t++) {
      v = (v | bitR(right, base + 8 * t, 7 - 2 * t) | bitR(left, base + 8 * t, 6 - 2 * t)) >>> 0;
    }
    out[outOffset + INV_ORDER[k]] = v & 0xff;
  }
}

function cryptBlock(input, key, keyOffset, encrypt) {
  const schedule = donorSchedule(key, keyOffset, encrypt);
  const output = Buffer.allocUnsafe(input.length);

  for (let offset = 0; offset < input.length; offset += 8) {
    let left = 0;
    let right = 0;
    for (let i = 0; i < 32; i++) {
      left = (left | bitNum(input, offset, IPL[i], 31 - i)) >>> 0;
      right = (right | bitNum(input, offset, IPR[i], 31 - i)) >>> 0;
    }

    for (let round = 0; round < 15; round++) {
      const previous = right;
      right = (donorF(right, schedule[round]) ^ left) >>> 0;
      left = previous;
    }
    left = (donorF(right, schedule[15]) ^ left) >>> 0;

    donorJoin(left, right, output, offset);
  }
  return output;
}

function decrypt3Des(cipher) {
  if (!cipher || cipher.length === 0 || cipher.length % 8 !== 0) return null;
  const buf1 = cryptBlock(cipher, QRC_KEY, 16, false);
  const buf2 = cryptBlock(buf1, QRC_KEY, 8, true);
  return cryptBlock(buf2, QRC_KEY, 0, false);
}

export function decryptQrcHex(hexStr) {
  const raw = String(hexStr || '');
  if (Buffer.byteLength(raw, 'utf8') > MAX_DECODED_BYTES) return '';
  const clean = raw.replace(/\s+/g, '');
  if (clean.length < 16 || clean.length % 2 !== 0 || clean.length / 2 > MAX_RESPONSE_BYTES) return '';
  if (!/^[0-9a-fA-F]+$/.test(clean)) return '';

  const cipher = Buffer.from(clean, 'hex');
  const plainBytes = decrypt3Des(cipher);
  if (!plainBytes) return '';

  const inflated = inflateSafe(plainBytes, MAX_DECODED_BYTES);
  if (!inflated || inflated.length === 0) return '';
  return inflated.toString('utf8');
}

const XML_CONTENT_RE = /LyricContent="([\s\S]*?)"/;
const OFFSET_RE = /^\[offset:(-?\d+)\]/i;
const LINE_RE = /^\[(\d+),(\d+)\](.*)$/;
const TOKEN_RE = /(.*?)\((\d+),(\d+)\)/g;

export function qrcToTtml(qrcText) {
  let content = String(qrcText || '');
  if (!content || Buffer.byteLength(content, 'utf8') > MAX_DECODED_BYTES) return '';

  const xmlMatch = content.match(XML_CONTENT_RE);
  if (xmlMatch) {
    content = xmlMatch[1]
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, '\'')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
  }

  const lines = content.split(/\r?\n/);
  if (lines.length > MAX_LINES) return '';

  let offset = 0;
  const paragraphs = [];

  for (const rawLine of lines) {
    if (rawLine.length > MAX_LINE_LENGTH) return '';
    const line = rawLine.trim();
    const offM = line.match(OFFSET_RE);
    if (offM) {
      const parsed = Number(offM[1]);
      if (Number.isSafeInteger(parsed)) offset = parsed;
      continue;
    }

    const lm = line.match(LINE_RE);
    if (!lm) continue;
    const rawStart = Number(lm[1]);
    const rawDur = Number(lm[2]);
    if (!Number.isSafeInteger(rawStart) || !Number.isSafeInteger(rawDur)) continue;
    const lineStart = Math.max(0, rawStart + offset);
    const lineEnd = lineStart + Math.max(0, rawDur);
    const rest = lm[3];

    const tokens = [];
    TOKEN_RE.lastIndex = 0;
    let tm;
    while ((tm = TOKEN_RE.exec(rest)) !== null) {
      const text = tm[1];
      const wStart = Number(tm[2]);
      const wDur = Number(tm[3]);
      if (!text.trim() || !Number.isSafeInteger(wStart) || !Number.isSafeInteger(wDur)) continue;
      const startMs = Math.max(0, wStart + offset);
      tokens.push({
        startMs,
        endMs: startMs + Math.max(0, wDur),
        text,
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

export function parseQrc(hexOrQrcText, trackDurationMs = 0) {
  let qrc = String(hexOrQrcText || '').trim();
  if (!qrc) return null;
  if (!qrc.startsWith('[') && !qrc.startsWith('<')) {
    qrc = decryptQrcHex(qrc);
  }
  if (!qrc) return null;
  const ttml = qrcToTtml(qrc);
  if (!ttml) return null;
  return parseTtml(ttml, trackDurationMs);
}

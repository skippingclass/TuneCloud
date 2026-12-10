// Ported from plasma_lrc/src/parsers/yrcparser.cpp (NetEase YRC word-synced format)
import { isCreditOrNotice } from './filter.js';
import { MAX_DECODED_BYTES, MAX_LINE_LENGTH, MAX_LINES } from './limits.js';
import { applyTokenSpacing } from './punctuation.js';
import { escapeXml, formatSeconds, parseTtml } from './ttml.js';

const LINE_RE = /^\[(\d+),(\d+)\](.*)$/;
const WORD_RE = /\((\d+),(\d+),[^()\r\n]*\)([\s\S]*?)(?=\(\d+,\d+,|$)/g;
const RELATIVE_SLACK_MS = 1000;

export function yrcToTtml(yrcText) {
  const raw = String(yrcText || '');
  if (!raw) return '';
  if (Buffer.byteLength(raw, 'utf8') > MAX_DECODED_BYTES) return '';

  const lines = raw.split(/\r?\n/);
  if (lines.length > MAX_LINES) return '';

  const paragraphs = [];

  for (const rawLine of lines) {
    if (rawLine.length > MAX_LINE_LENGTH) return '';
    const line = rawLine.trim();
    const m = line.match(LINE_RE);
    if (!m) continue;

    const lineStart = Number(m[1]);
    const lineDur = Number(m[2]);
    if (!Number.isSafeInteger(lineStart) || !Number.isSafeInteger(lineDur)) continue;
    const lineEnd = lineStart + Math.max(0, lineDur);
    const rest = m[3];

    const tokens = [];
    let base = null;

    WORD_RE.lastIndex = 0;
    let wm;
    while ((wm = WORD_RE.exec(rest)) !== null) {
      const start = Number(wm[1]);
      const dur = Number(wm[2]);
      const text = wm[3];
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(dur) || !text.trim()) continue;

      if (base === null) {
        base = (lineStart - start > RELATIVE_SLACK_MS) ? lineStart : 0;
      }
      tokens.push({
        startMs: base + start,
        endMs: base + start + Math.max(0, dur),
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

export function parseYrc(yrcText, trackDurationMs = 0) {
  const ttml = yrcToTtml(yrcText);
  if (!ttml) return null;
  return parseTtml(ttml, trackDurationMs);
}

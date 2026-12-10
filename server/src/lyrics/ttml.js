// Ported from plasma_lrc/src/parsers/ttmlparser.cpp -> outputs TuneCloud richLines + clean LRC
import { isCreditOrNotice } from './filter.js';
import { MAX_DECODED_BYTES, MAX_LINES, MAX_WORDS, richLinesToLrc } from './limits.js';

function isCjkHanziOrKana(c) {
  if (!c) return false;
  const u = c.charCodeAt(0);
  return (u >= 0x3040 && u <= 0x30FF)
    || (u >= 0x3400 && u <= 0x4DBF)
    || (u >= 0x4E00 && u <= 0x9FFF)
    || (u >= 0xF900 && u <= 0xFAFF);
}

function isOpenBracket(c) {
  return c === '(' || c === '[' || c === '{' || c === '\uFF08' || c === '\u3010';
}

function isCloseBracket(c) {
  return c === ')' || c === ']' || c === '}' || c === '\uFF09' || c === '\u3011';
}

function isClosingPunctuation(c) {
  return c === ',' || c === '.' || c === '?' || c === '!' || c === ':' || c === ';'
    || c === '\uFF0C' || c === '\u3002' || c === '\uFF01' || c === '\uFF1F'
    || c === '\uFF1A' || c === '\uFF1B';
}

function calculateShouldInsertSpace(pendingSpace, leadingWs, built, trimmed) {
  if (!trimmed) return false;
  const needSpaceBeforeBracket = built.length > 0
    && !built.endsWith(' ')
    && (isOpenBracket(trimmed[0]) || isCloseBracket(built[built.length - 1]));

  let shouldInsertSpace = pendingSpace || leadingWs > 0 || needSpaceBeforeBracket;

  if (built.length > 0) {
    const prevC = built[built.length - 1];
    const nextC = trimmed[0];
    if (isCjkHanziOrKana(prevC) && isCjkHanziOrKana(nextC)) shouldInsertSpace = false;
    if (isOpenBracket(prevC)) shouldInsertSpace = false;
    if (isCloseBracket(nextC) || isClosingPunctuation(nextC)) shouldInsertSpace = false;
  }

  return shouldInsertSpace;
}

export function decodeXmlEntities(str) {
  if (!str || !str.includes('&')) return str || '';
  return str.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (match, ent) => {
    if (ent === 'amp') return '&';
    if (ent === 'lt') return '<';
    if (ent === 'gt') return '>';
    if (ent === 'quot') return '"';
    if (ent === 'apos') return '\'';
    if (ent.startsWith('#x') || ent.startsWith('#X')) {
      const code = parseInt(ent.slice(2), 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : match;
    }
    if (ent.startsWith('#')) {
      const code = parseInt(ent.slice(1), 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : match;
    }
    return match;
  });
}

export function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function parseTimeUnit(rawValue, msPerUnit) {
  const value = String(rawValue || '').trim();
  if (!value) return null;
  const decimal = value.startsWith('+') ? value.slice(1) : value;
  const dot = decimal.indexOf('.');
  const whole = dot < 0 ? decimal : decimal.slice(0, dot);
  const fraction = dot < 0 ? '' : decimal.slice(dot + 1);

  if ((whole.length > 0 || fraction.length > 0) && /^\d*$/.test(whole) && /^\d*$/.test(fraction)) {
    const units = whole.length > 0 ? Number(whole) : 0;
    if (!Number.isSafeInteger(units) || units < 0) return null;
    let ms = units * msPerUnit;
    if (!Number.isSafeInteger(ms)) return null;
    if (msPerUnit === 1000 && fraction.length > 0) {
      let place = 100;
      for (const ch of fraction.slice(0, 3)) {
        ms += Number(ch) * place;
        place = Math.floor(place / 10);
      }
    }
    return ms;
  }

  const num = Number(value);
  if (Number.isFinite(num) && num >= 0) {
    const ms = Math.floor(num * msPerUnit);
    return Number.isSafeInteger(ms) && ms >= 0 ? ms : null;
  }
  return null;
}

export function parseTtmlTimestamp(timeStr) {
  const s = String(timeStr || '').trim();
  if (!s) return null;
  if (s.toLowerCase().endsWith('ms')) {
    return parseTimeUnit(s.slice(0, -2), 1);
  }
  if (s.toLowerCase().endsWith('s')) {
    return parseTimeUnit(s.slice(0, -1), 1000);
  }
  if (!s.includes(':')) {
    return parseTimeUnit(s, 1000);
  }
  const parts = s.split(':');
  if (parts.length > 3) return null;
  let clockMs = 0;
  for (let i = 0; i < parts.length - 1; i++) {
    const raw = parts[i].trim();
    if (!/^\d+$/.test(raw)) return null;
    const units = Number(raw);
    if (!Number.isSafeInteger(units) || units < 0) return null;
    const scale = i + 2 === parts.length ? 60000 : 3600000;
    const delta = units * scale;
    if (!Number.isSafeInteger(delta) || !Number.isSafeInteger(clockMs + delta)) return null;
    clockMs += delta;
  }
  const secMs = parseTimeUnit(parts[parts.length - 1], 1000);
  if (secMs === null || !Number.isSafeInteger(clockMs + secMs)) return null;
  return clockMs + secMs;
}

export function formatSeconds(ms) {
  const safe = Math.max(0, Math.round(ms));
  const sec = Math.floor(safe / 1000);
  const rem = safe % 1000;
  return `${sec}.${String(rem).padStart(3, '0')}s`;
}

function isAttrNameStart(code) {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95;
}

function isAttrNameChar(code) {
  return isAttrNameStart(code) || (code >= 48 && code <= 57) || code === 58 || code === 46 || code === 45;
}

function isSpaceChar(code) {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12;
}

// Linear O(N) XML attribute scanner (immune to O(N^2) regex backtracking).
function parseAttributes(attrStr) {
  const attrs = Object.create(null);
  const len = attrStr.length;
  let i = 0;
  while (i < len) {
    while (i < len && isSpaceChar(attrStr.charCodeAt(i))) i++;
    if (i >= len) break;
    if (!isAttrNameStart(attrStr.charCodeAt(i))) {
      i++;
      continue;
    }
    const nameStart = i;
    i++;
    while (i < len && isAttrNameChar(attrStr.charCodeAt(i))) i++;
    const name = attrStr.slice(nameStart, i);

    while (i < len && isSpaceChar(attrStr.charCodeAt(i))) i++;
    if (i >= len || attrStr.charCodeAt(i) !== 61 /* '=' */) {
      continue;
    }
    i++; // consume '='
    while (i < len && isSpaceChar(attrStr.charCodeAt(i))) i++;
    if (i >= len) break;
    const quote = attrStr.charCodeAt(i);
    if (quote !== 34 /* '"' */ && quote !== 39 /* "'" */) {
      continue;
    }
    i++; // consume opening quote
    const valStart = i;
    const closeIdx = attrStr.indexOf(quote === 34 ? '"' : "'", valStart);
    if (closeIdx < 0) break;
    attrs[name] = decodeXmlEntities(attrStr.slice(valStart, closeIdx));
    i = closeIdx + 1;
  }
  return attrs;
}

function getAttr(attrs, localName) {
  if (attrs[localName] !== undefined) return attrs[localName];
  const suffix = `:${localName}`;
  for (const key of Object.keys(attrs)) {
    if (key.endsWith(suffix)) return attrs[key];
  }
  return '';
}

function localTagName(rawName) {
  const colon = rawName.indexOf(':');
  return colon >= 0 ? rawName.slice(colon + 1) : rawName;
}

const MAX_XML_TOKENS = 250_000;
const MAX_NESTING_DEPTH = 64;

/**
 * Lightweight zero-dependency XML tokenizer suitable for TTML documents.
 */
function tokenizeXml(xml) {
  const tokens = [];
  let i = 0;
  const len = xml.length;

  while (i < len) {
    if (tokens.length > MAX_XML_TOKENS) return null;
    const lt = xml.indexOf('<', i);
    if (lt < 0) {
      if (i < len) tokens.push({ type: 'text', text: decodeXmlEntities(xml.slice(i)) });
      break;
    }
    if (lt > i) {
      tokens.push({ type: 'text', text: decodeXmlEntities(xml.slice(i, lt)) });
    }
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      i = end < 0 ? len : end + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      const content = end < 0 ? xml.slice(lt + 9) : xml.slice(lt + 9, end);
      tokens.push({ type: 'text', text: content });
      i = end < 0 ? len : end + 3;
      continue;
    }
    if (xml.startsWith('<?', lt) || xml.startsWith('<!', lt)) {
      const end = xml.indexOf('>', lt + 2);
      i = end < 0 ? len : end + 1;
      continue;
    }
    const gt = xml.indexOf('>', lt + 1);
    if (gt < 0) break;
    const rawTag = xml.slice(lt + 1, gt).trim();
    i = gt + 1;

    if (!rawTag) continue;
    if (rawTag.startsWith('/')) {
      const name = localTagName(rawTag.slice(1).trim().split(/\s/)[0]);
      tokens.push({ type: 'end', name });
      continue;
    }
    const selfClosing = rawTag.endsWith('/');
    const body = selfClosing ? rawTag.slice(0, -1).trim() : rawTag;
    const spaceIdx = body.search(/\s/);
    const rawName = spaceIdx < 0 ? body : body.slice(0, spaceIdx);
    const attrStr = spaceIdx < 0 ? '' : body.slice(spaceIdx + 1);
    const name = localTagName(rawName);
    const attrs = attrStr ? parseAttributes(attrStr) : Object.create(null);
    tokens.push({ type: 'start', name, attrs, selfClosing });
    if (selfClosing) {
      tokens.push({ type: 'end', name });
    }
  }
  return tokens;
}

/**
 * Builds clean text + syllable array from a sequence of chunks (either lead or a single bg group).
 */
function assembleRun(chunks, fallbackStartMs) {
  let built = '';
  let pendingSpace = false;
  const words = [];

  for (const c of chunks) {
    if (c.isWhitespace) {
      pendingSpace = true;
      continue;
    }
    if (c.isTimed) {
      const piece = c.text;
      let leadingWs = 0;
      while (leadingWs < piece.length && /\s/.test(piece[leadingWs])) leadingWs++;
      let trailingWs = 0;
      while (trailingWs < piece.length && /\s/.test(piece[piece.length - 1 - trailingWs])) trailingWs++;
      const trimmed = piece.replace(/\r?\n+/g, ' ').replace(/\s+/g, ' ').trim();
      if (!trimmed) {
        pendingSpace = true;
        continue;
      }
      const insertSpace = calculateShouldInsertSpace(pendingSpace, leadingWs, built, trimmed);
      if (insertSpace && built.length > 0 && !built.endsWith(' ')) {
        built += ' ';
      }
      const textStart = built.length;
      built += trimmed;
      const textEnd = built.length;
      words.push({
        text: trimmed,
        startMs: c.startMs >= 0 ? c.startMs : fallbackStartMs,
        endMs: c.endMs > (c.startMs >= 0 ? c.startMs : fallbackStartMs) ? c.endMs : -1,
        textStart,
        textEnd,
      });
      pendingSpace = trailingWs > 0;
    } else if (c.text && c.text.trim()) {
      const trimmed = c.text.replace(/\r?\n+/g, ' ').replace(/\s+/g, ' ').trim();
      const insertSpace = calculateShouldInsertSpace(pendingSpace, 0, built, trimmed);
      if (insertSpace && built.length > 0 && !built.endsWith(' ')) {
        built += ' ';
      }
      built += trimmed;
      pendingSpace = /\s$/.test(c.text);
    }
  }

  return { text: built.trim(), words };
}

function finalizeSyllables(words, lineEndMs) {
  if (!words || words.length === 0) return null;
  const syllables = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const next = words[i + 1];
    let endMs = w.endMs;
    if (endMs <= w.startMs) {
      if (next && next.startMs > w.startMs) endMs = next.startMs;
      else endMs = Math.max(w.startMs + 80, lineEndMs);
    }
    const entry = {
      text: w.text,
      startMs: Math.max(0, Math.round(w.startMs)),
      endMs: Math.max(Math.round(w.startMs) + 1, Math.round(endMs)),
    };
    if (next && w.textEnd === next.textStart) {
      entry.partOfWord = true;
    }
    syllables.push(entry);
  }
  return syllables;
}

/**
 * Parses a TTML string into TuneCloud's rich lyrics format.
 * Returns { synced: true, type: 'syllable'|'line', lyrics, richLines } or null.
 */
export function parseTtml(ttmlContent, trackDurationMs = 0) {
  const raw = String(ttmlContent || '').trim();
  if (!raw) return null;
  if (Buffer.byteLength(raw, 'utf8') > MAX_DECODED_BYTES) return null;
  if (!/<(?:[\w-]+:)?tt\b/i.test(raw)) return null;

  const tokens = tokenizeXml(raw);
  if (!tokens) return null;
  let isExplicitlyUnsynced = false;
  let hasAnyWordTimings = false;
  let timedLinesCount = 0;
  let totalWords = 0;
  let primaryAgent = null;
  const parsedLines = [];

  for (let idx = 0; idx < tokens.length; idx++) {
    const tok = tokens[idx];
    if (tok.type !== 'start') continue;

    if (tok.name === 'tt') {
      const timingVal = getAttr(tok.attrs, 'timing').trim().toLowerCase();
      if (timingVal === 'none' || timingVal === 'unsynced') {
        isExplicitlyUnsynced = true;
      }
      continue;
    }

    if (tok.name !== 'p') continue;

    const pAttrs = tok.attrs;
    const hasPBegin = pAttrs.begin !== undefined;
    const pBegin = hasPBegin ? parseTtmlTimestamp(pAttrs.begin) : null;
    const hasInvalidBegin = hasPBegin && pBegin === null;
    const pEnd = pAttrs.end !== undefined ? parseTtmlTimestamp(pAttrs.end) : null;

    const pRole = getAttr(pAttrs, 'role').trim();
    const pIsBg = pRole === 'x-bg';
    const pAgent = getAttr(pAttrs, 'agent').trim();
    if (pAgent && !primaryAgent && !pIsBg) {
      primaryAgent = pAgent === 'v2' ? 'v1' : pAgent;
    }
    const isOpposite = Boolean(pAgent && primaryAgent && pAgent !== primaryAgent && pAgent !== 'v1000');

    let nextBgGroupId = 0;
    const pBgGroup = pIsBg ? nextBgGroupId++ : -1;

    const contextStack = [{
      tag: 'p',
      isBackground: pIsBg,
      backgroundGroup: pBgGroup,
      begin: -1,
      end: -1,
      hasChildSpans: false,
      skip: false,
    }];

    const chunks = [];
    let directText = '';

    while (contextStack.length > 0 && idx + 1 < tokens.length) {
      idx++;
      const inner = tokens[idx];
      const top = contextStack[contextStack.length - 1];

      if (top.skip) {
        if (inner.type === 'start') {
          contextStack.push({ ...top, tag: inner.name, skip: true });
        } else if (inner.type === 'end') {
          contextStack.pop();
        }
        continue;
      }

      if (inner.type === 'start') {
        if (inner.name === 'span') {
          const role = getAttr(inner.attrs, 'role').trim();
          if (role === 'x-translation' || role === 'x-roman') {
            contextStack.push({ tag: 'span', skip: true });
            continue;
          }
          top.hasChildSpans = true;

          const isBgRole = role === 'x-bg';
          const isBg = top.isBackground || isBgRole;
          let bgGroup = top.backgroundGroup;
          if (isBgRole && !top.isBackground) {
            bgGroup = nextBgGroupId++;
            chunks.push({ isWhitespace: true, isBackground: false, backgroundGroup: -1 });
          }

          const hasBeginAttr = inner.attrs.begin !== undefined;
          const spanBegin = hasBeginAttr ? parseTtmlTimestamp(inner.attrs.begin) : null;
          const spanEnd = inner.attrs.end !== undefined ? parseTtmlTimestamp(inner.attrs.end) : null;

          if (isBgRole) {
            contextStack.push({
              tag: 'span',
              isBackground: isBg,
              backgroundGroup: bgGroup,
              begin: spanBegin !== null ? spanBegin : -1,
              end: spanEnd !== null ? spanEnd : -1,
              hasChildSpans: false,
              skip: false,
            });
          } else if (spanBegin !== null) {
            // Collect leaf timed span text until matching </span>, skipping nested translation/romanization subtrees
            // and honoring nested child timed spans when present.
            let depth = 1;
            let skipDepth = 0;
            let spanText = '';
            let sawChildTimedSpan = false;
            const nestedStartIdx = idx;
            while (depth > 0 && idx + 1 < tokens.length) {
              idx++;
              const st = tokens[idx];
              if (st.type === 'start') {
                depth++;
                if (skipDepth > 0) {
                  skipDepth++;
                } else if (st.name === 'span') {
                  const childRole = getAttr(st.attrs, 'role').trim();
                  if (childRole === 'x-translation' || childRole === 'x-roman') {
                    skipDepth = 1;
                  } else if (childRole === 'x-bg' || (st.attrs.begin !== undefined && parseTtmlTimestamp(st.attrs.begin) !== null)) {
                    sawChildTimedSpan = true;
                    break;
                  }
                }
              } else if (st.type === 'end') {
                depth--;
                if (skipDepth > 0) skipDepth--;
              } else if (st.type === 'text' && skipDepth === 0) {
                spanText += st.text;
              }
            }
            if (sawChildTimedSpan) {
              // Rewind and process as a container span so child timed/bg spans are parsed properly.
              if (contextStack.length >= MAX_NESTING_DEPTH) return null;
              idx = nestedStartIdx;
              contextStack.push({
                tag: 'span',
                isBackground: isBg,
                backgroundGroup: bgGroup,
                begin: spanBegin,
                end: spanEnd !== null ? spanEnd : -1,
                hasChildSpans: false,
                skip: false,
              });
            } else {
              chunks.push({
                isTimed: true,
                isWhitespace: false,
                text: spanText,
                startMs: spanBegin,
                endMs: spanEnd !== null ? spanEnd : -1,
                isBackground: isBg,
                backgroundGroup: bgGroup,
              });
            }
          } else {
            contextStack.push({
              tag: 'span',
              isBackground: isBg,
              backgroundGroup: bgGroup,
              begin: -1,
              end: -1,
              hasChildSpans: false,
              skip: false,
            });
          }
        } else if (inner.name === 'br') {
          chunks.push({ isWhitespace: true, isBackground: top.isBackground, backgroundGroup: top.backgroundGroup });
          directText += ' ';
          contextStack.push({ tag: 'br', skip: true });
        } else {
          contextStack.push({ tag: inner.name, skip: true });
        }
      } else if (inner.type === 'text') {
        if (!inner.text.trim()) {
          if (chunks.length > 0) {
            chunks.push({ isWhitespace: true, isBackground: top.isBackground, backgroundGroup: top.backgroundGroup });
            directText += ' ';
          }
        } else if (top.begin >= 0 && !top.hasChildSpans) {
          chunks.push({
            isTimed: true,
            isWhitespace: false,
            text: inner.text,
            startMs: top.begin,
            endMs: top.end,
            isBackground: top.isBackground,
            backgroundGroup: top.backgroundGroup,
          });
        } else {
          chunks.push({
            isTimed: false,
            isWhitespace: false,
            text: inner.text,
            isBackground: top.isBackground,
            backgroundGroup: top.backgroundGroup,
          });
          directText += inner.text;
        }
      } else if (inner.type === 'end') {
        contextStack.pop();
        if (contextStack.length > 0) {
          const parentCtx = contextStack[contextStack.length - 1];
          chunks.push({ isWhitespace: true, isBackground: parentCtx.isBackground, backgroundGroup: parentCtx.backgroundGroup });
        }
      }
    }

    // Separate lead chunks vs inline background vocal groups (when paragraph itself is lead)
    const leadChunks = pIsBg ? chunks : chunks.filter((c) => !c.isBackground);
    const bgGroupsMap = new Map();
    if (!pIsBg) {
      for (const c of chunks) {
        if (c.isBackground && c.backgroundGroup >= 0) {
          if (!bgGroupsMap.has(c.backgroundGroup)) bgGroupsMap.set(c.backgroundGroup, []);
          bgGroupsMap.get(c.backgroundGroup).push(c);
        }
      }
    }

    const baseStart = pBegin !== null ? Math.max(0, pBegin) : 0;
    const leadRun = assembleRun(leadChunks, baseStart);

    let lineText = leadRun.words.length > 0 ? leadRun.text : '';
    let startMs = baseStart;
    let endMs = pEnd !== null && pEnd > baseStart ? pEnd : baseStart;

    if (leadRun.words.length === 0) {
      if (pBegin === null && hasInvalidBegin) continue;
      lineText = (leadRun.text || directText).replace(/\r?\n+/g, ' ').replace(/\s+/g, ' ').trim();
    } else {
      if (totalWords + leadRun.words.length > MAX_WORDS) return null;
      if (pBegin === null) {
        let minStart = Infinity;
        for (const w of leadRun.words) {
          if (w.startMs < minStart) minStart = w.startMs;
        }
        startMs = Number.isFinite(minStart) ? minStart : 0;
      }
      if (pEnd === null || pEnd <= startMs) {
        let maxEnd = startMs;
        for (const w of leadRun.words) {
          const cand = w.endMs > 0 ? w.endMs : w.startMs;
          if (cand > maxEnd) maxEnd = cand;
        }
        endMs = maxEnd;
      }
    }

    // Assemble inline background vocal groups
    const background = [];
    for (const bgChunks of bgGroupsMap.values()) {
      const bgRun = assembleRun(bgChunks, startMs);
      if (!bgRun.text || isCreditOrNotice(bgRun.text)) continue;
      if (totalWords + leadRun.words.length + bgRun.words.length > MAX_WORDS) return null;
      let bgStart = startMs;
      let bgEnd = endMs;
      if (bgRun.words.length > 0) {
        let minBg = Infinity;
        for (const w of bgRun.words) {
          if (w.startMs < minBg) minBg = w.startMs;
        }
        bgStart = Number.isFinite(minBg) ? minBg : startMs;
        let maxBg = bgStart;
        for (const w of bgRun.words) {
          const cand = w.endMs > 0 ? w.endMs : w.startMs;
          if (cand > maxBg) maxBg = cand;
        }
        bgEnd = maxBg;
      }
      const bgSyllables = finalizeSyllables(bgRun.words, bgEnd);
      if (bgSyllables) totalWords += bgSyllables.length;
      background.push({
        startMs: Math.max(0, Math.round(bgStart)),
        endMs: Math.max(Math.round(bgStart) + 1, Math.round(bgEnd)),
        text: bgRun.text,
        ...(bgSyllables ? { syllables: bgSyllables } : {}),
      });
    }

    if (!lineText && background.length > 0) {
      // Paragraph contained only x-bg spans
      const firstBg = background.shift();
      lineText = firstBg.text;
      startMs = firstBg.startMs;
      endMs = firstBg.endMs;
      if (firstBg.syllables) {
        leadRun.words = firstBg.syllables.map((s, i) => ({
          text: s.text,
          startMs: s.startMs,
          endMs: s.endMs,
          textStart: i * 2,
          textEnd: s.partOfWord ? (i + 1) * 2 : i * 2 + 1,
        }));
      }
    }

    if (!lineText || isCreditOrNotice(lineText)) continue;

    if (leadRun.words.length > 0 || background.some((b) => b.syllables?.length)) {
      hasAnyWordTimings = true;
    }
    if (pBegin !== null || leadRun.words.length > 0) {
      timedLinesCount++;
    }
    totalWords += leadRun.words.length;
    if (parsedLines.length >= MAX_LINES || totalWords > MAX_WORDS) return null;

    parsedLines.push({
      startMs: Math.max(0, Math.round(startMs)),
      endMs: Math.max(0, Math.round(endMs)),
      text: lineText,
      words: leadRun.words,
      opposite: isOpposite,
      background: background.length > 0 ? background : null,
      isStandaloneBg: pIsBg,
    });
  }

  if (parsedLines.length === 0) return null;

  const hasAdvancingTimestamps = parsedLines.some((l) => l.startMs > 0);
  const isUnsynced = isExplicitlyUnsynced
    || timedLinesCount === 0
    || (parsedLines.length > 1 && !hasAdvancingTimestamps && !hasAnyWordTimings);
  if (isUnsynced) return null;

  parsedLines.sort((a, b) => a.startMs - b.startMs);

  // Reject wildly out-of-range lyrics when track duration is known (>15% overrun)
  if (trackDurationMs > 0) {
    const lastStart = parsedLines[parsedLines.length - 1].startMs;
    if (lastStart > trackDurationMs && lastStart - trackDurationMs > trackDurationMs * 0.15) {
      return null;
    }
  }

  // Finalize line endMs and syllable arrays
  const richLines = [];
  for (let i = 0; i < parsedLines.length; i++) {
    const line = parsedLines[i];
    if (line.endMs <= line.startMs) {
      const nextStart = parsedLines[i + 1]?.startMs;
      if (nextStart !== undefined && nextStart > line.startMs) {
        line.endMs = nextStart;
      } else if (trackDurationMs > line.startMs) {
        line.endMs = Math.min(trackDurationMs, line.startMs + 5000);
      } else {
        line.endMs = line.startMs + 3500;
      }
    }

    const syllables = finalizeSyllables(line.words, line.endMs);
    const outLine = {
      startMs: line.startMs,
      endMs: line.endMs,
      text: line.text,
    };
    if (line.opposite) outLine.opposite = true;
    if (line.isStandaloneBg) outLine.isBackground = true;
    if (syllables) outLine.syllables = syllables;
    if (line.background) outLine.background = line.background;
    richLines.push(outLine);
  }

  const lrc = richLinesToLrc(richLines);
  if (!lrc) return null;

  return {
    synced: true,
    type: hasAnyWordTimings ? 'syllable' : 'line',
    lyrics: lrc,
    richLines,
  };
}

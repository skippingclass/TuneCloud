const TIMESTAMP = /\[(\d+):(\d{2})(?:[.:](\d{1,3}))?\]/g;
const WORD_TIMESTAMP = /<(\d+):(\d{2})(?:[.:](\d{1,3}))?>/g;

function parseStampMs(min, sec, frac, offset) {
  if (Number(sec) >= 60) return null;
  // Per LRC specification (and server subsonic.js): positive [offset:+N] shifts lyrics earlier.
  return Math.max(0, Number(min) * 60000 + Number(sec) * 1000 + Number((frac || '').padEnd(3, '0')) - offset);
}

/**
 * Extracts real word-level timings from enhanced LRC (`<mm:ss.xx>word`), such as lrc.red.
 * Returns a Map keyed by line `startMs` -> `Array<{ text, startMs, endMs, isWord }>`,
 * or `null` when the lyrics have no real inline word timestamps.
 */
export function parseEnhancedLrcWords(text, duration = 0) {
  if (typeof text !== 'string' || !WORD_TIMESTAMP.test(text)) {
    WORD_TIMESTAMP.lastIndex = 0;
    return null;
  }
  WORD_TIMESTAMP.lastIndex = 0;
  const offset = Number(text.match(/\[offset:\s*([+-]?\d+)\s*\]/i)?.[1] || 0);
  const rawEntries = [];

  for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.trim();
    const prefix = line.match(/^(?:\[\d+:\d{2}(?:[.:]\d{1,3})?\])+/)?.[0];
    if (!prefix) continue;
    const body = line.slice(prefix.length).trim();
    for (const match of prefix.matchAll(TIMESTAMP)) {
      const startMs = parseStampMs(match[1], match[2], match[3], offset);
      if (startMs === null) continue;
      rawEntries.push({ startMs, body });
    }
  }
  if (rawEntries.length === 0) return null;

  rawEntries.sort((a, b) => a.startMs - b.startMs);
  const grouped = [];
  for (const entry of rawEntries) {
    const prev = grouped.at(-1);
    if (prev?.startMs === entry.startMs) {
      if (entry.body) prev.bodies.push(entry.body);
    } else {
      grouped.push({ startMs: entry.startMs, bodies: entry.body ? [entry.body] : [] });
    }
  }

  const result = new Map();
  let hasAnyWords = false;

  for (let i = 0; i < grouped.length; i++) {
    const group = grouped[i];
    const lineEndMs = grouped[i + 1]?.startMs ?? (duration * 1000 > group.startMs ? duration * 1000 : group.startMs + 4000);
    const combinedBody = group.bodies.join('\n');
    const stamps = [...combinedBody.matchAll(WORD_TIMESTAMP)];
    if (stamps.length < 2) continue;

    const pieces = [];
    let cursor = 0;
    let currentStartMs = group.startMs;
    let trailingEndMs = null;

    for (let s = 0; s < stamps.length; s++) {
      const m = stamps[s];
      const idx = m.index ?? 0;
      const before = combinedBody.slice(cursor, idx);
      if (before) {
        pieces.push({ text: before, startMs: currentStartMs, hasStamp: s > 0 });
      }
      const stampMs = parseStampMs(m[1], m[2], m[3], offset);
      if (stampMs !== null) currentStartMs = stampMs;
      cursor = idx + m[0].length;
    }
    const tail = combinedBody.slice(cursor);
    if (tail && tail.trim()) {
      pieces.push({ text: tail, startMs: currentStartMs, hasStamp: true });
    } else if (stamps.length > 0 && currentStartMs > group.startMs) {
      // lrc.red terminates each line with an explicit end timestamp (e.g. `<00:16.07>`).
      trailingEndMs = currentStartMs;
    }

    const effectiveLineEndMs = trailingEndMs ?? lineEndMs;
    const timedTokens = [];
    for (let p = 0; p < pieces.length; p++) {
      const piece = pieces[p];
      const nextStart = pieces[p + 1]?.startMs ?? effectiveLineEndMs;
      const pieceEnd = Math.max(piece.startMs + 80, nextStart);
      const subParts = piece.text.split(/(\s+)/);
      for (const part of subParts) {
        if (!part) continue;
        if (/^\s+$/.test(part)) {
          timedTokens.push({ text: part, isWord: false, startMs: piece.startMs, endMs: pieceEnd });
        } else {
          timedTokens.push({ text: part, isWord: true, startMs: piece.startMs, endMs: pieceEnd });
        }
      }
    }

    while (timedTokens.length > 0 && !timedTokens[0].isWord) timedTokens.shift();
    while (timedTokens.length > 0 && !timedTokens[timedTokens.length - 1].isWord) timedTokens.pop();

    if (timedTokens.some((t) => t.isWord)) {
      result.set(group.startMs, timedTokens);
      hasAnyWords = true;
    }
  }

  return hasAnyWords ? result : null;
}

export function parseLrc(text, duration = 0) {
  if (typeof text !== 'string') return [];
  const offset = Number(text.match(/\[offset:\s*([+-]?\d+)\s*\]/i)?.[1] || 0);
  const entries = [];
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.trim();
    const prefix = line.match(/^(?:\[\d+:\d{2}(?:[.:]\d{1,3})?\])+/)?.[0];
    if (!prefix) continue;
    const content = line.slice(prefix.length).replace(/<\d+:\d{2}(?:[.:]\d{1,3})?>/g, '').trim();
    for (const match of prefix.matchAll(TIMESTAMP)) {
      if (Number(match[2]) >= 60) continue;
      const startMs = Math.max(0, Number(match[1]) * 60000 + Number(match[2]) * 1000 + Number((match[3] || '').padEnd(3, '0')) - offset);
      entries.push({ startMs, text: content });
    }
  }
  entries.sort((a, b) => a.startMs - b.startMs);
  const groups = [];
  for (const entry of entries) {
    const previous = groups.at(-1);
    if (previous?.startMs === entry.startMs) {
      if (entry.text && !previous.text.split('\n').includes(entry.text)) {
        previous.text = [previous.text, entry.text].filter(Boolean).join('\n');
      }
    } else groups.push({ ...entry });
  }
  return groups.map((entry, index) => ({
    ...entry,
    endMs: groups[index + 1]?.startMs ?? (duration * 1000 > entry.startMs ? duration * 1000 : Infinity),
  }));
}

function buildSyllableTokens(syllables) {
  if (!Array.isArray(syllables) || syllables.length === 0) return null;
  const tokens = [];
  for (let s = 0; s < syllables.length; s++) {
    const syl = syllables[s];
    if (!syl || typeof syl.text !== 'string' || !syl.text.length || !Number.isFinite(syl.startMs)) continue;
    const sStart = Math.max(0, Math.round(syl.startMs));
    const sEnd = Number.isFinite(syl.endMs) && syl.endMs > sStart ? Math.round(syl.endMs) : sStart + 100;
    const partOfWord = syl.partOfWord === true;
    tokens.push({ text: syl.text, startMs: sStart, endMs: sEnd, isWord: true, partOfWord });
    if (!partOfWord && s < syllables.length - 1) {
      const nextSylStart = Number.isFinite(syllables[s + 1]?.startMs)
        ? Math.round(syllables[s + 1].startMs)
        : sEnd;
      tokens.push({ text: ' ', startMs: sEnd, endMs: Math.max(sEnd, nextSylStart), isWord: false });
    }
  }
  return tokens.some((t) => t.isWord) ? tokens : null;
}

export function parseRichLines(richLines, duration = 0) {
  if (!Array.isArray(richLines) || richLines.length === 0) return null;
  const preliminary = [];

  for (let i = 0; i < richLines.length; i++) {
    const raw = richLines[i];
    if (!raw || typeof raw.text !== 'string' || !Number.isFinite(raw.startMs)) continue;

    let background = null;
    let bgMinStart = Infinity;
    let bgMaxEnd = 0;
    if (Array.isArray(raw.background) && raw.background.length > 0) {
      const parsedBg = [];
      for (const bg of raw.background) {
        if (!bg || typeof bg.text !== 'string' || !bg.text.trim()) continue;
        const bgStart = Number.isFinite(bg.startMs) ? Math.max(0, Math.round(bg.startMs)) : Math.max(0, Math.round(raw.startMs));
        const bgEnd = Number.isFinite(bg.endMs) && bg.endMs > bgStart ? Math.round(bg.endMs) : bgStart + 800;
        if (bgStart < bgMinStart) bgMinStart = bgStart;
        if (bgEnd > bgMaxEnd) bgMaxEnd = bgEnd;
        const bgWordTokens = buildSyllableTokens(bg.syllables);
        parsedBg.push({
          startMs: bgStart,
          endMs: bgEnd,
          text: bg.text,
          ...(bgWordTokens ? { wordTokens: bgWordTokens } : {}),
        });
      }
      if (parsedBg.length > 0) background = parsedBg;
    }

    const startMs = Math.max(0, Math.min(Math.round(raw.startMs), Number.isFinite(bgMinStart) ? bgMinStart : Infinity));
    const candidateEnd = Math.max(
      Number.isFinite(raw.endMs) ? Math.round(raw.endMs) : 0,
      bgMaxEnd
    );
    const rawEndMs = candidateEnd > startMs ? candidateEnd : null;
    preliminary.push({ raw, startMs, rawEndMs, background, order: i });
  }

  if (preliminary.length === 0) return null;
  preliminary.sort((a, b) => (a.startMs - b.startMs) || (a.order - b.order));

  const lines = [];
  const wordLines = new Map();
  let hasWords = false;

  for (let i = 0; i < preliminary.length; i++) {
    const { raw, startMs, rawEndMs, background } = preliminary[i];
    const nextStartMs = preliminary[i + 1] ? preliminary[i + 1].startMs : null;

    let endMs;
    if (nextStartMs !== null) {
      // Keep the line highlighted across short gaps; release it on genuine instrumental breaks (>1.8s).
      endMs = rawEndMs !== null && nextStartMs - rawEndMs > 1800
        ? Math.min(nextStartMs, rawEndMs + 400)
        : nextStartMs;
    } else if (rawEndMs !== null) {
      endMs = rawEndMs + 600;
    } else {
      endMs = duration * 1000 > startMs ? duration * 1000 : Infinity;
    }

    const wordTokens = buildSyllableTokens(raw.syllables);
    if (wordTokens) {
      hasWords = true;
      if (!wordLines.has(startMs)) wordLines.set(startMs, wordTokens);
    }

    const line = { startMs, endMs, text: raw.text };
    if (rawEndMs !== null) line.vocalEndMs = rawEndMs;
    if (raw.opposite === true) line.opposite = true;
    if (background) line.background = background;
    if (wordTokens) line.wordTokens = wordTokens;
    lines.push(line);
  }

  return { lines, wordLines: hasWords ? wordLines : null };
}

export const INTERLUDE_THRESHOLD_MS = 3000;

/**
 * Synthesizes musical interlude dot rows (`isInterlude: true`) matching Spicy Lyrics's
 * LyricsTimelineBuilder:
 * - Intro pause >= 3000ms before the first vocal line.
 * - Gaps >= 3000ms between a line's true vocal end (`vocalEndMs`) and the next vocal line.
 * - Explicit empty LRC break lines lasting >= 3000ms.
 * Short gaps (< 3000ms) keep the preceding line highlighted smoothly without inserting dots.
 */
export function insertInterludes(lines, thresholdMs = INTERLUDE_THRESHOLD_MS) {
  if (!Array.isArray(lines) || lines.length === 0) return [];
  const timeline = [];
  let prevVocal = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const hasText = Boolean(line.text && line.text.trim());

    if (!hasText) {
      const gapDur = Number.isFinite(line.endMs) ? line.endMs - line.startMs : 0;
      if (gapDur >= thresholdMs) {
        const last = timeline[timeline.length - 1];
        if (!last?.isInterlude || line.startMs >= last.endMs) {
          timeline.push({ startMs: line.startMs, endMs: line.endMs, text: '', isInterlude: true });
        }
      }
      continue;
    }

    if (prevVocal === null) {
      if (line.startMs >= thresholdMs) {
        const last = timeline[timeline.length - 1];
        if (!last?.isInterlude) {
          timeline.push({ startMs: 0, endMs: line.startMs, text: '', isInterlude: true });
        }
      }
    } else if (Number.isFinite(prevVocal.vocalEndMs) && line.startMs - prevVocal.vocalEndMs >= thresholdMs) {
      const last = timeline[timeline.length - 1];
      if (!last?.isInterlude) {
        if (last === prevVocal) {
          timeline[timeline.length - 1] = { ...prevVocal, endMs: prevVocal.vocalEndMs };
        }
        timeline.push({ startMs: prevVocal.vocalEndMs, endMs: line.startMs, text: '', isInterlude: true });
      }
    }

    timeline.push(line);
    prevVocal = line;
  }

  return timeline;
}

const WIDE_CJK_RE = /[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/;

/**
 * Groups consecutive word/syllable tokens that belong to the same word (not separated by whitespace)
 * so wrapped lines never break mid-word between syllables (while allowing CJK lines to wrap freely).
 */
export function groupWordTokens(tokens) {
  if (!Array.isArray(tokens) || tokens.length === 0) return [];
  const groups = [];
  let run = [];

  const flush = () => {
    if (run.length === 0) return;
    if (run.length === 1) groups.push({ type: 'word', token: run[0] });
    else groups.push({ type: 'group', tokens: run });
    run = [];
  };

  for (const tok of tokens) {
    if (tok.isWord) {
      if (WIDE_CJK_RE.test(tok.text)) {
        flush();
        groups.push({ type: 'word', token: tok });
      } else {
        run.push(tok);
      }
    } else {
      flush();
      groups.push({ type: 'space', text: tok.text });
    }
  }
  flush();
  return groups;
}

export function activeLineIndex(lines, currentTime) {
  const timeMs = currentTime * 1000;
  let low = 0, high = lines.length - 1, result = -1;
  while (low <= high) {
    const middle = (low + high) >>> 1;
    if (lines[middle].startMs <= timeMs) { result = middle; low = middle + 1; }
    else high = middle - 1;
  }
  return result >= 0 && timeMs < lines[result].endMs ? result : -1;
}

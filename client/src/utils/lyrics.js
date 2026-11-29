const TIMESTAMP = /\[(\d+):(\d{2})(?:[.:](\d{1,3}))?\]/g;
const WORD_TIMESTAMP = /<(\d+):(\d{2})(?:[.:](\d{1,3}))?>/g;

function parseStampMs(min, sec, frac, offset) {
  if (Number(sec) >= 60) return null;
  return Math.max(0, Number(min) * 60000 + Number(sec) * 1000 + Number((frac || '').padEnd(3, '0')) + offset);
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
      const startMs = Math.max(0, Number(match[1]) * 60000 + Number(match[2]) * 1000 + Number((match[3] || '').padEnd(3, '0')) + offset);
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

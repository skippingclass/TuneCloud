import { useEffect, useState, useRef, useCallback } from 'react';
import {
  api,
  emitTrackLyricsChanged,
  onAuthChanged,
  onAuthExpired,
  onTrackUpdated,
  onLyricsSettingsChanged,
  onTrackLyricsChanged,
} from '../api.js';
import { parseLrc, parseEnhancedLrcWords, parseRichLines, insertInterludes } from '../utils/lyrics.js';

const cache = new Map();
const keyFor = (id) => (id == null ? null : String(id));
onTrackUpdated((id) => { const k = keyFor(id); if (k) cache.delete(k); });
onLyricsSettingsChanged(() => { cache.clear(); });
onAuthChanged(() => { cache.clear(); });
onAuthExpired(() => { cache.clear(); });

function setCacheEntry(id, data) {
  const k = keyFor(id);
  if (!k) return;
  if (cache.size >= 200 && !cache.has(k)) cache.delete(cache.keys().next().value);
  cache.set(k, data);
}

// Keep module-level cache consistent even when the user switches tracks while a mutation is in flight.
onTrackLyricsChanged((changedId, payload) => {
  const k = keyFor(changedId);
  if (!k) return;
  if (payload?.reset) {
    cache.delete(k);
    return;
  }
  if (payload?.response) {
    const prev = cache.get(k);
    const nextData = buildLyricsData(payload.response, prev?._duration || 0);
    if (!nextData.notFound) {
      nextData._duration = prev?._duration || 0;
      setCacheEntry(k, nextData);
    } else {
      cache.delete(k);
    }
    return;
  }
  if (payload && Number.isFinite(payload.offsetMs)) {
    const cached = cache.get(k);
    if (cached) {
      setCacheEntry(k, { ...cached, offsetMs: Math.round(payload.offsetMs) });
    }
  }
});

function buildLyricsData(response, duration) {
  const text = typeof response?.lyrics === 'string' ? response.lyrics : '';
  const rich = response?.synced ? parseRichLines(response.richLines, duration) : null;
  const rawLines = rich ? rich.lines : (response?.synced ? parseLrc(text, duration) : []);
  const enhancedSource = typeof response?.enhancedLyrics === 'string' && response.enhancedLyrics.trim()
    ? response.enhancedLyrics
    : text;
  const wordLines = rich
    ? rich.wordLines
    : (response?.synced ? parseEnhancedLrcWords(enhancedSource, duration) : null);
  const linesWithVocalEnds = (!rich && wordLines)
    ? rawLines.map((line) => {
        const tokens = wordLines.get(line.startMs);
        const lastWord = tokens ? [...tokens].reverse().find((t) => t.isWord) : null;
        return lastWord && lastWord.endMs > line.startMs && lastWord.endMs < line.endMs
          ? { ...line, vocalEndMs: lastWord.endMs }
          : line;
      })
    : rawLines;
  const lines = response?.synced ? insertInterludes(linesWithVocalEnds) : [];
  if (!(lines.length ? lines.some(line => line.text.trim()) : text.trim())) {
    return { notFound: true };
  }
  const hasWordSync = Boolean(wordLines && wordLines.size > 0);
  return {
    synced: lines.length > 0,
    hasWordSync,
    lines,
    wordLines,
    text: lines.length ? null : text,
    source: response.source || 'lrclib',
    attribution: response.attribution || null,
    offsetMs: Number.isFinite(Number(response.offsetMs)) ? Math.round(Number(response.offsetMs)) : 0,
    manualOverride: Boolean(response.manualOverride),
  };
}

// All player layouts use the same successful-result cache. Failed requests are
// retried on reopening; aborted or late responses never replace another track.
export function useTrackLyrics(track, enabled) {
  const [attempt, setAttempt] = useState(0);
  const request = useRef(null);
  const [result, setResult] = useState({ trackId: null, loading: true, data: null });

  useEffect(() => onTrackUpdated(id => {
    if (String(id) !== String(track?.id)) return;
    request.current?.abort();
    setAttempt(value => value + 1);
  }), [track?.id]);

  useEffect(() => onLyricsSettingsChanged(() => {
    request.current?.abort();
    setAttempt(value => value + 1);
  }), []);

  useEffect(() => onTrackLyricsChanged((changedId, payload) => {
    const k = keyFor(changedId);
    if (!k || k !== keyFor(track?.id)) return;
    if (payload?.reset) {
      cache.delete(k);
      request.current?.abort();
      setAttempt(value => value + 1);
      return;
    }
    if (payload?.response) {
      request.current?.abort();
      request.current = null;
      const nextData = buildLyricsData(payload.response, track?.duration || 0);
      if (!nextData.notFound) {
        nextData._duration = track?.duration || 0;
        setCacheEntry(k, nextData);
      } else {
        cache.delete(k);
      }
      setResult({ trackId: track.id, loading: false, data: nextData });
      return;
    }
    if (payload && Number.isFinite(payload.offsetMs)) {
      const nextOffset = Math.round(payload.offsetMs);
      const cached = cache.get(k);
      if (cached) {
        const updated = { ...cached, offsetMs: nextOffset };
        setCacheEntry(k, updated);
        setResult({ trackId: track.id, loading: false, data: updated });
      } else {
        setResult((prev) => (prev.trackId === track.id && prev.data && !prev.data.notFound
          ? { ...prev, data: { ...prev.data, offsetMs: nextOffset } }
          : prev));
      }
    }
  }), [track?.id, track?.duration]);

  useEffect(() => {
    if (!enabled || !track) return;
    const id = track.id;
    const k = keyFor(id);
    if (k && cache.has(k)) {
      setResult({ trackId: id, loading: false, data: cache.get(k) });
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setResult({ trackId: id, loading: true, data: null });
    api.lyrics({ id, title: track.title || track.file_name || track.fileName || '', artist: track.artist || '', duration: track.duration || 0 }, { signal: controller.signal })
      .then(response => {
        if (controller.signal.aborted) return;
        const data = buildLyricsData(response, track.duration);
        if (data.notFound) {
          setResult({ trackId: id, loading: false, data });
          return;
        }
        data._duration = track.duration || 0;
        setCacheEntry(k, data);
        setResult({ trackId: id, loading: false, data });
      })
      .catch(error => {
        if (!controller.signal.aborted && error.name !== 'AbortError') {
          setResult({ trackId: id, loading: false, data: { notFound: true } });
        }
      });
    return () => controller.abort();
  }, [enabled, track?.id, attempt]);

  const setLiveOffset = useCallback((offsetMs) => {
    if (!track?.id || !Number.isFinite(offsetMs)) return;
    emitTrackLyricsChanged(track.id, { offsetMs: Math.round(offsetMs) });
  }, [track?.id]);

  return {
    loading: enabled && (result.trackId !== track?.id || result.loading),
    data: result.trackId === track?.id ? result.data : null,
    retry: () => setAttempt(value => value + 1),
    setLiveOffset,
  };
}

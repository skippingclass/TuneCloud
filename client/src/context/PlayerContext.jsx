import { createContext, useContext, useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { api, onTrackUpdated } from '../api.js';
import {
  gaplessLookaheadSec,
  isPlayableTrack,
  playbackEventId,
  readPlaybackSession,
  shuffleOrder,
} from '../utils/playback.js';
import {
  readAudioQuality,
  onAudioQualityChanged,
  resolveTrackStreamProfile,
} from '../utils/audioQuality.js';
import { createLastfmTracker } from '../utils/lastfm.js';
import { toast } from '../components/layout/Toast.jsx';

const VOL_KEY = 'tunecloud-volume';
const PREV_RESTART_THRESHOLD_SEC = 3;
const PlayerContext = createContext(null);

function canRestartInPlace(el, isTranscoded) {
  if (!isTranscoded) return true;
  try {
    return Boolean(el?.seekable && el.seekable.length > 0 && el.seekable.start(0) <= 0.1);
  } catch {
    return false;
  }
}

export function PlayerProvider({ children, userId = 'local' }) {
  const sessionKey = `tunecloud-playback:${userId}`;
  const [saved] = useState(() => readPlaybackSession(sessionKey));
  const restoringRef = useRef(Boolean(saved));
  const pendingSeekRef = useRef(saved?.currentTime ?? null);
  const audioRef = useRef(null);
  const deckElsRef = useRef([null, null]);
  const activeDeckRef = useRef(0);
  const [activeDeck, setActiveDeck] = useState(0);
  const [standbyTrackId, setStandbyTrackId] = useState(null);
  const swappedRef = useRef(false);
  const transitionInFlightRef = useRef(false);
  const outgoingCleanupRef = useRef(null);
  const preloadedRef = useRef({ deck: 1, trackId: null, queueIndex: -1 });
  const webAudioRef = useRef(null);
  const [queue, setQueue] = useState(saved?.queue || []);
  const [queueIndex, setQueueIndex] = useState(saved?.queueIndex ?? -1);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(saved?.currentTime || 0);
  const [duration, setDuration] = useState(0);
  const [repeat, setRepeat] = useState(saved?.repeat || 'none'); // 'none' | 'all' | 'one'
  const [shuffle, setShuffle] = useState(saved?.shuffle || false);
  const [order, setOrder] = useState(saved?.order || []);
  const [sleepUntil, setSleepUntil] = useState(null); // timestamp or 'track'
  const [isNowPlayingOpen, setIsNowPlayingOpen] = useState(false);
  const [isLyricsOpen, setIsLyricsOpen] = useState(false);
  const [playerView, setPlayerView] = useState('lyrics');
  const [fullscreenRequestId, setFullscreenRequestId] = useState(0);
  const pendingFullscreenRef = useRef(false);
  const [isQueueOpen, setIsQueueOpen] = useState(false);
  const [volume, setVolumeState] = useState(() => {
    try {
      const saved = localStorage.getItem(VOL_KEY);
      if (saved !== null) {
        const val = parseFloat(saved);
        if (!isNaN(val)) return Math.max(0, Math.min(1, val));
      }
      return 0.7;
    } catch {
      return 0.7;
    }
  });
  const [muted, setMuted] = useState(false);
  const [playbackKey, setPlaybackKey] = useState(0);
  const [audioQuality, setAudioQuality] = useState(() => readAudioQuality());
  const [streamCapabilities, setStreamCapabilities] = useState(null);
  const [streamOffset, setStreamOffsetState] = useState(0);
  const [tailCleanupSeq, setTailCleanupSeq] = useState(0);
  const streamOffsetRef = useRef(0);
  const resumeAfterSrcChangeRef = useRef(null);
  const lastServerSeekAtRef = useRef(0);
  const serverSeekTimerRef = useRef(null);
  const setStreamOffset = useCallback((value) => {
    const clean = Number.isFinite(value) && value > 0 ? value : 0;
    streamOffsetRef.current = clean;
    setStreamOffsetState(clean);
  }, []);
  const scrobbledRef = useRef(saved?.scrobbled || false);
  const lastfmRef = useRef(null);
  useEffect(() => {
    const tracker = createLastfmTracker(userId);
    lastfmRef.current = tracker;
    return () => { tracker.stop(); lastfmRef.current = null; };
  }, [userId]);
  const listeningRef = useRef(null);
  if (!listeningRef.current) listeningRef.current = { startedAt: saved?.startedAt || null, lastfmConnection: saved?.lastfmConnection, lastfmQueued: saved?.lastfmQueued || false, nowPlayingSent: saved?.nowPlayingSent || false, seconds: saved?.listenedSeconds || 0, eventId: saved?.eventId || playbackEventId(), pending: false, retryAfter: 0, sample: null };
  const resetListening = useCallback(() => {
    scrobbledRef.current = false;
    listeningRef.current = { startedAt: null, nowPlayingSent: false, seconds: 0, eventId: playbackEventId(), pending: false, retryAfter: 0, sample: null };
  }, []);
  const playRequestIdRef = useRef(0);
  const mountedRef = useRef(true);
  const volumeRef = useRef(volume);
  volumeRef.current = volume;
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const currentTimeRef = useRef(saved?.currentTime || 0);
  currentTimeRef.current = currentTime;
  const getTargetVolume = useCallback(() => (mutedRef.current ? 0 : volumeRef.current), []);
  const readLivePosition = useCallback(() => {
    const el = audioRef.current;
    if (el?.ended) return 0;
    if (el && ((el.readyState || 0) > 0 || el.currentTime > 0) && Number.isFinite(el.currentTime) && el.currentTime >= 0) {
      return (streamOffsetRef.current || 0) + el.currentTime;
    }
    return currentTimeRef.current || 0;
  }, []);

  // Lazily attach both audio decks to a single shared Web Audio graph so OS audio output
  // stays warm across deck swaps (eliminating ~40–100ms device-open latency on track changes).
  const ensureWebAudio = useCallback(() => {
    if (typeof window === 'undefined') return null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    let graph = webAudioRef.current;
    if (!graph) {
      try {
        const ctx = new AudioCtx();
        const master = ctx.createGain();
        master.gain.value = getTargetVolume();
        master.connect(ctx.destination);
        graph = { ctx, master, attached: new WeakSet(), deckGains: [null, null] };
        webAudioRef.current = graph;
      } catch {
        return null;
      }
    }
    for (let i = 0; i < 2; i++) {
      const el = deckElsRef.current[i];
      if (!el || graph.attached.has(el)) continue;
      try {
        const src = graph.ctx.createMediaElementSource(el);
        const gain = graph.ctx.createGain();
        gain.gain.value = 1;
        src.connect(gain);
        gain.connect(graph.master);
        graph.attached.add(el);
        graph.deckGains[i] = gain;
        el.volume = 1;
      } catch {}
    }
    if (graph.ctx.state === 'suspended') {
      graph.ctx.resume?.().catch(() => {});
    }
    return graph;
  }, [getTargetVolume]);

  const applyVolumeToOutput = useCallback((vol) => {
    const graph = webAudioRef.current;
    const el = audioRef.current;
    if (graph?.ctx && graph.master && el && graph.attached?.has(el)) {
      try {
        const now = graph.ctx.currentTime;
        graph.master.gain.cancelScheduledValues(now);
        graph.master.gain.setTargetAtTime(vol, now, 0.008);
        return;
      } catch {}
    }
    if (el) el.volume = vol;
  }, []);

  const cancelOutgoingTail = useCallback(() => {
    const tail = outgoingCleanupRef.current;
    if (!tail) return;
    outgoingCleanupRef.current = null;
    tail.cleanup(true);
  }, []);

  const cancelServerSeek = useCallback(() => {
    if (serverSeekTimerRef.current) {
      clearTimeout(serverSeekTimerRef.current);
      serverSeekTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      playRequestIdRef.current += 1;
      cancelServerSeek();
      cancelOutgoingTail();
      const graph = webAudioRef.current;
      webAudioRef.current = null;
      for (const gain of graph?.deckGains || []) {
        try { gain?.disconnect?.(); } catch {}
      }
      try { graph?.master?.disconnect?.(); } catch {}
      try { graph?.ctx?.close?.(); } catch {}
    };
  }, [cancelOutgoingTail, cancelServerSeek]);

  useEffect(() => {
    let active = true;
    const controllers = new Set();
    const unsubscribe = onTrackUpdated((id) => {
      const controller = new AbortController();
      controllers.add(controller);
      api
        .track(id, { signal: controller.signal })
        .then((updated) => {
          if (!active || controller.signal.aborted) return;
          setQueue((previous) =>
            previous.map((track) => (String(track.id) === String(id) ? { ...track, ...updated } : track))
          );
        })
        .catch(() => {})
        .finally(() => {
          controllers.delete(controller);
        });
    });
    return () => {
      active = false;
      if (typeof unsubscribe === 'function') unsubscribe();
      for (const controller of controllers) controller.abort();
      controllers.clear();
    };
  }, []);

  const currentTrack = queueIndex >= 0 && queueIndex < queue.length ? queue[queueIndex] : null;
  const currentTrackRef = useRef(currentTrack);
  currentTrackRef.current = currentTrack;
  const audioQualityRef = useRef(audioQuality);
  audioQualityRef.current = audioQuality;

  const activeStreamProfile = useMemo(
    () => resolveTrackStreamProfile(currentTrack, audioQuality, streamCapabilities),
    [currentTrack, audioQuality, streamCapabilities],
  );
  const activeStreamProfileRef = useRef(activeStreamProfile);
  activeStreamProfileRef.current = activeStreamProfile;

  useEffect(() => {
    const controller = new AbortController();
    api.streamCapabilities({ signal: controller.signal })
      .then((caps) => {
        if (controller.signal.aborted || !caps || typeof caps !== 'object') return;
        const track = currentTrackRef.current;
        if (track) {
          const prevProfile = activeStreamProfileRef.current;
          const nextProfile = resolveTrackStreamProfile(track, audioQualityRef.current, caps);
          const profileChanged = prevProfile.transcoded !== nextProfile.transcoded
            || prevProfile.params?.format !== nextProfile.params?.format
            || prevProfile.params?.bitrate !== nextProfile.params?.bitrate;
          if (profileChanged) {
            const el = audioRef.current;
            const wasPlaying = Boolean(resumeAfterSrcChangeRef.current || (el && !el.paused));
            const livePos = (el && Number.isFinite(el.currentTime))
              ? (streamOffsetRef.current || 0) + el.currentTime
              : 0;
            const preservedPos = pendingSeekRef.current ?? (livePos > 0.5 ? livePos : 0);
            resumeAfterSrcChangeRef.current = wasPlaying;
            if (nextProfile.transcoded) {
              pendingSeekRef.current = null;
              setStreamOffset(preservedPos > 0.5 ? preservedPos : 0);
            } else {
              setStreamOffset(0);
              pendingSeekRef.current = preservedPos > 0.5 ? preservedPos : null;
            }
          }
        }
        setStreamCapabilities(caps);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [userId, setStreamOffset]);

  const queueOrder = useMemo(() => shuffle ? order : queue.map((_, index) => index), [shuffle, order, queue]);

  const safePlay = useCallback((el) => {
    if (!el || typeof el.play !== 'function') return;
    restoringRef.current = false;
    ensureWebAudio();
    const reqId = ++playRequestIdRef.current;
    try {
      if (el.error && typeof el.load === 'function') {
        el.load();
      }
      const playPromise = el.play();
      if (playPromise && typeof playPromise.then === 'function') {
        playPromise
          .then(() => {
            if (mountedRef.current && reqId === playRequestIdRef.current) {
              setIsPlaying(true);
            }
          })
          .catch(() => {
            if (mountedRef.current && reqId === playRequestIdRef.current) {
              setIsPlaying(false);
            }
          });
      } else {
        setIsPlaying(true);
      }
    } catch {
      if (mountedRef.current && reqId === playRequestIdRef.current) {
        setIsPlaying(false);
      }
    }
  }, [ensureWebAudio]);

  // Sync volume with active audio output immediately whenever volume, muted, or track changes
  useEffect(() => {
    applyVolumeToOutput(muted ? 0 : volume);
  }, [volume, muted, currentTrack, activeDeck, applyVolumeToOutput]);

  const setVolume = useCallback((v) => {
    setVolumeState((prev) => {
      const nextVal = typeof v === 'function' ? v(prev) : v;
      const clamped = Math.max(0, Math.min(1, nextVal));
      try {
        localStorage.setItem(VOL_KEY, clamped);
      } catch {}
      return clamped;
    });
    setMuted(false);
  }, []);

  const toggleMute = useCallback(() => {
    setMuted((m) => !m);
  }, []);

  const toggleRepeat = useCallback(() => {
    setRepeat((r) => (r === 'none' ? 'all' : r === 'all' ? 'one' : 'none'));
  }, []);

  const toggleShuffle = useCallback(() => {
    if (!shuffle) setOrder(shuffleOrder(queue.length, queueIndex));
    setShuffle((s) => !s);
  }, [shuffle, queue.length, queueIndex]);

  // Window title update
  useEffect(() => {
    if (currentTrack) {
      document.title = `${currentTrack.artist || 'Unknown'} — ${currentTrack.title || currentTrack.fileName || currentTrack.file_name}`;
    } else {
      document.title = 'TuneCloud';
    }
  }, [currentTrack]);

  // MediaSession API metadata & playbackState integration
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    if (!currentTrack) {
      navigator.mediaSession.metadata = null;
      navigator.mediaSession.playbackState = 'none';
      return;
    }

    let artwork = [];
    if (currentTrack.cover_path) {
      try {
        const url = api.coverUrl(currentTrack.cover_path);
        const absUrl = new URL(url, window.location.origin).href;
        artwork = [
          { src: absUrl, sizes: '96x96', type: 'image/jpeg' },
          { src: absUrl, sizes: '128x128', type: 'image/jpeg' },
          { src: absUrl, sizes: '256x256', type: 'image/jpeg' },
          { src: absUrl, sizes: '512x512', type: 'image/jpeg' },
        ];
      } catch {}
    }

    if (typeof MediaMetadata !== 'undefined') {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: currentTrack.title || currentTrack.file_name || currentTrack.fileName || 'Unknown Track',
        artist: currentTrack.artist || 'Unknown Artist',
        album: currentTrack.album || '',
        artwork,
      });
    }
  }, [currentTrack]);

  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    if (!currentTrack) {
      navigator.mediaSession.playbackState = 'none';
    } else {
      navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
    }
  }, [isPlaying, currentTrack]);

  const pickNext = useCallback(() => {
    if (!queue.length) return -1;
    const sequence = queueOrder;
    const position = sequence.indexOf(queueIndex);
    return sequence[position + 1] ?? (repeat === 'all' ? sequence[0] ?? -1 : -1);
  }, [queue, queueIndex, repeat, queueOrder]);

  const pickPrev = useCallback(() => {
    if (!queue.length) return -1;
    const sequence = queueOrder;
    const position = sequence.indexOf(queueIndex);
    return sequence[position - 1] ?? (repeat === 'all' ? sequence[sequence.length - 1] ?? -1 : -1);
  }, [queue, queueIndex, repeat, queueOrder]);

  const selectQueueIndex = useCallback((idx) => {
    if (!Number.isInteger(idx) || idx < 0 || idx >= queue.length || queue[idx].available === false) return;
    cancelServerSeek();
    cancelOutgoingTail();
    restoringRef.current = false;
    pendingSeekRef.current = null;
    resumeAfterSrcChangeRef.current = null;
    setStreamOffset(0);
    resetListening();
    setCurrentTime(0);
    setQueueIndex(idx);
    setPlaybackKey((k) => k + 1);
  }, [queue, cancelServerSeek, cancelOutgoingTail, resetListening, setStreamOffset]);

  // True 0ms gapless deck swap: starts the preloaded standby deck at full 100% gain (no attack dip),
  // while letting an auto-ending outgoing deck finish its final ~35ms tail naturally to `ended`.
  const performGaplessSwap = useCallback((nextIdx, nextTrack, { immediateStopOutgoing = false } = {}) => {
    if (!nextTrack || transitionInFlightRef.current) return false;
    const curDeck = activeDeckRef.current;
    const nextDeck = 1 - curDeck;
    const outgoing = deckElsRef.current[curDeck];
    const incoming = deckElsRef.current[nextDeck];
    if (!incoming || !outgoing) return false;
    const pre = preloadedRef.current;
    if (pre.deck !== nextDeck || String(pre.trackId) !== String(nextTrack.id)) return false;
    if ((incoming.readyState || 0) < 2) return false;

    transitionInFlightRef.current = true;
    cancelOutgoingTail();
    const graph = ensureWebAudio();

    const outgoingTrackId = currentTrack?.id ?? null;
    try {
      incoming.currentTime = 0;
      if (graph?.deckGains?.[nextDeck]) {
        graph.deckGains[nextDeck].gain.setValueAtTime(1, graph.ctx.currentTime);
      } else {
        incoming.volume = getTargetVolume();
      }
    } catch {}

    const outgoingHadOffset = streamOffsetRef.current > 0;
    restoringRef.current = false;
    pendingSeekRef.current = null;
    resumeAfterSrcChangeRef.current = null;
    cancelServerSeek();
    setStreamOffset(0);

    const reqId = ++playRequestIdRef.current;
    try {
      const p = incoming.play?.();
      if (p && typeof p.then === 'function') {
        p.then(() => {
          if (mountedRef.current && reqId === playRequestIdRef.current) setIsPlaying(true);
        }).catch(() => {
          if (mountedRef.current && reqId === playRequestIdRef.current) setIsPlaying(false);
        });
      } else {
        setIsPlaying(true);
      }
    } catch {
      transitionInFlightRef.current = false;
      return false;
    }

    preloadedRef.current = { deck: curDeck, trackId: null, queueIndex: -1 };
    activeDeckRef.current = nextDeck;
    audioRef.current = incoming;
    swappedRef.current = true;
    setActiveDeck(nextDeck);

    resetListening();
    setCurrentTime(0);
    setDuration(
      Number.isFinite(incoming.duration) && incoming.duration > 0
        ? incoming.duration
        : (Number.isFinite(nextTrack.duration) && nextTrack.duration > 0 ? nextTrack.duration : 0)
    );
    setQueueIndex(nextIdx);
    setPlaybackKey((k) => k + 1);

    if (immediateStopOutgoing || outgoingHadOffset || outgoing.ended || outgoing.paused) {
      try {
        outgoing.pause?.();
        outgoing.currentTime = 0;
      } catch {}
      setStandbyTrackId(null);
      transitionInFlightRef.current = false;
      return true;
    }

    // Keep outgoing src intact for its final ~35ms tail until it naturally ends, then release the deck.
    setStandbyTrackId(outgoingTrackId);
    let cleaned = false;
    let timerId = null;
    const cleanup = (forcePause = false) => {
      if (cleaned) return;
      cleaned = true;
      if (outgoingCleanupRef.current?.cleanup === cleanup) outgoingCleanupRef.current = null;
      if (timerId) clearTimeout(timerId);
      outgoing.removeEventListener?.('ended', onOutgoingEnded);
      try {
        if (forcePause || !outgoing.paused) outgoing.pause?.();
        outgoing.currentTime = 0;
      } catch {}
      if (mountedRef.current) {
        setStandbyTrackId((prev) => (prev === outgoingTrackId ? null : prev));
        setTailCleanupSeq((s) => s + 1);
      }
      transitionInFlightRef.current = false;
    };
    const onOutgoingEnded = () => cleanup(false);
    outgoing.addEventListener?.('ended', onOutgoingEnded, { once: true });
    timerId = setTimeout(() => cleanup(true), 220);
    outgoingCleanupRef.current = { cleanup };

    return true;
  }, [cancelServerSeek, cancelOutgoingTail, currentTrack?.id, ensureWebAudio, getTargetVolume, resetListening, setStreamOffset]);

  const next = useCallback(() => {
    const idx = pickNext();
    if (idx >= 0) {
      cancelServerSeek();
      const nextTrack = queue[idx];
      if (nextTrack && performGaplessSwap(idx, nextTrack, { immediateStopOutgoing: true })) {
        return;
      }
      cancelOutgoingTail();
      restoringRef.current = false;
      pendingSeekRef.current = null;
      resumeAfterSrcChangeRef.current = null;
      setStreamOffset(0);
      resetListening();
      setCurrentTime(0);
      setQueueIndex(idx);
      setPlaybackKey((k) => k + 1);
    }
  }, [pickNext, queue, performGaplessSwap, cancelServerSeek, cancelOutgoingTail, resetListening, setStreamOffset]);

  const seek = useCallback((time, { immediate = false } = {}) => {
    const el = audioRef.current;
    listeningRef.current.sample = null;
    const safeTime = Number.isFinite(time) ? Math.max(0, time) : 0;
    const trackDur = Number.isFinite(currentTrack?.duration) && currentTrack.duration > 0 ? currentTrack.duration : null;
    const elDur = el && Number.isFinite(el.duration) && el.duration > 0 ? el.duration : null;
    const maxDur = streamOffsetRef.current > 0 ? (trackDur ?? (elDur !== null ? streamOffsetRef.current + elDur : null)) : (elDur ?? trackDur);
    const targetTime = maxDur !== null ? Math.min(safeTime, maxDur) : safeTime;

    if (el?.readyState === 0 && !activeStreamProfileRef.current?.transcoded) {
      pendingSeekRef.current = targetTime;
      currentTimeRef.current = targetTime;
      setCurrentTime(targetTime);
      return;
    }

    pendingSeekRef.current = null;
    if (el) {
      const isTranscoded = Boolean(activeStreamProfileRef.current?.transcoded);
      let canNativeSeek = !isTranscoded && streamOffsetRef.current === 0;
      if (isTranscoded && streamOffsetRef.current === 0 && elDur !== null && el.seekable && el.seekable.length > 0) {
        try {
          const sStart = el.seekable.start(0);
          const sEnd = el.seekable.end(el.seekable.length - 1);
          if (targetTime >= sStart - 0.5 && targetTime <= sEnd + 0.5) {
            canNativeSeek = true;
          }
        } catch {}
      }

      if (canNativeSeek) {
        el.currentTime = targetTime;
        currentTimeRef.current = targetTime;
        setCurrentTime(targetTime);
      } else if (isTranscoded) {
        // Server-side timeOffset seek for uncached live transcoded pipes (or streams already offset).
        const nextOffset = targetTime < 0.25 ? 0 : targetTime;
        const shouldResume = Boolean(resumeAfterSrcChangeRef.current || !el.paused);
        const targetTrackId = currentTrackRef.current?.id;
        const commitServerSeek = () => {
          serverSeekTimerRef.current = null;
          if (!mountedRef.current || currentTrackRef.current?.id !== targetTrackId) return;
          const liveEl = audioRef.current;
          if (!liveEl) return;
          lastServerSeekAtRef.current = Date.now();
          if (Math.abs(nextOffset - streamOffsetRef.current) < 0.01) {
            if (!canRestartInPlace(liveEl, true) && typeof liveEl.load === 'function') {
              liveEl.load();
            } else {
              try { liveEl.currentTime = 0; } catch {}
            }
            if (shouldResume && liveEl.paused) safePlay(liveEl);
          } else {
            if (nextOffset === 0) {
              try { liveEl.currentTime = 0; } catch {}
            }
            resumeAfterSrcChangeRef.current = shouldResume;
            setStreamOffset(nextOffset);
          }
        };
        cancelServerSeek();
        const elapsed = Date.now() - lastServerSeekAtRef.current;
        if (immediate || elapsed >= 140) {
          commitServerSeek();
        } else {
          // Preserve playing state across rapid scrub drags and coalesce FFmpeg ?t= spawns.
          resumeAfterSrcChangeRef.current = shouldResume;
          serverSeekTimerRef.current = setTimeout(commitServerSeek, 140);
        }
        currentTimeRef.current = targetTime;
        setCurrentTime(targetTime);
      } else {
        el.currentTime = targetTime;
        currentTimeRef.current = targetTime;
        setCurrentTime(targetTime);
      }

      if (
        'mediaSession' in navigator &&
        'setPositionState' in navigator.mediaSession &&
        maxDur !== null
      ) {
        try {
          navigator.mediaSession.setPositionState({
            duration: maxDur,
            playbackRate: el.playbackRate || 1,
            position: targetTime,
          });
        } catch {}
      }
    } else {
      currentTimeRef.current = targetTime;
      setCurrentTime(targetTime);
    }
  }, [currentTrack?.duration, setStreamOffset, safePlay, cancelServerSeek]);

  const prev = useCallback(() => {
    if (!currentTrack) return;
    const pos = readLivePosition();
    if (pos > PREV_RESTART_THRESHOLD_SEC) {
      resetListening();
      seek(0, { immediate: true });
      return;
    }
    const idx = pickPrev();
    if (idx >= 0) {
      cancelServerSeek();
      cancelOutgoingTail();
      restoringRef.current = false;
      pendingSeekRef.current = null;
      resumeAfterSrcChangeRef.current = null;
      setStreamOffset(0);
      resetListening();
      currentTimeRef.current = 0;
      setCurrentTime(0);
      setQueueIndex(idx);
      setPlaybackKey((k) => k + 1);
    } else if (pos > 0) {
      seek(0, { immediate: true });
    }
  }, [currentTrack, readLivePosition, seek, pickPrev, cancelServerSeek, cancelOutgoingTail, resetListening, setStreamOffset]);

  const clearQueue = useCallback(() => {
    cancelServerSeek();
    cancelOutgoingTail();
    restoringRef.current = false;
    pendingSeekRef.current = null;
    resumeAfterSrcChangeRef.current = null;
    setStreamOffset(0);
    preloadedRef.current = { deck: 1 - activeDeckRef.current, trackId: null, queueIndex: -1 };
    setStandbyTrackId(null);
    setOrder([]);
    setSleepUntil(null);
    pendingFullscreenRef.current = false;
    setIsNowPlayingOpen(false);
    setIsLyricsOpen(false);
    playRequestIdRef.current += 1;
    resetListening();
    setQueue([]);
    setQueueIndex(-1);
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    for (const deckEl of deckElsRef.current) {
      if (deckEl) {
        deckEl.pause();
        deckEl.currentTime = 0;
      }
    }
    const graph = webAudioRef.current;
    if (graph) {
      webAudioRef.current = null;
      for (const gain of graph.deckGains || []) {
        try { gain?.disconnect?.(); } catch {}
      }
      try { graph.master?.disconnect?.(); } catch {}
      try { graph.ctx?.close?.(); } catch {}
    }
    if ('mediaSession' in navigator) {
      navigator.mediaSession.playbackState = 'none';
    }
  }, [cancelServerSeek, cancelOutgoingTail, resetListening, setStreamOffset]);

  // MediaSession Action Handlers
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;

    const setAction = (action, handler) => {
      try {
        navigator.mediaSession.setActionHandler(action, handler);
      } catch {}
    };

    setAction('play', () => safePlay(audioRef.current));
    setAction('pause', () => {
      cancelServerSeek();
      cancelOutgoingTail();
      resumeAfterSrcChangeRef.current = null;
      playRequestIdRef.current += 1;
      audioRef.current?.pause();
    });
    setAction('previoustrack', prev);
    setAction('nexttrack', next);
    setAction('seekto', (details) => {
      if (details?.seekTime != null) {
        seek(details.seekTime);
      }
    });
    setAction('seekbackward', (details) => {
      const offset = details?.seekOffset || 10;
      const el = audioRef.current;
      if (el) seek(Math.max(0, (streamOffsetRef.current || 0) + (el.currentTime || 0) - offset));
    });
    setAction('seekforward', (details) => {
      const offset = details?.seekOffset || 10;
      const el = audioRef.current;
      if (el) seek((streamOffsetRef.current || 0) + (el.currentTime || 0) + offset);
    });
    setAction('stop', () => {
      clearQueue();
    });

    return () => {
      const actions = [
        'play',
        'pause',
        'previoustrack',
        'nexttrack',
        'seekto',
        'seekbackward',
        'seekforward',
        'stop',
      ];
      actions.forEach((act) => setAction(act, null));
    };
  }, [next, prev, seek, clearQueue, safePlay, cancelServerSeek, cancelOutgoingTail]);

  const playTrack = useCallback(
    (track, trackList = null) => {
      if (!track) return;
      if (!isPlayableTrack(track)) {
        toast('This track is unavailable (file missing on disk)', 'warning');
        return;
      }
      const matchesEntry = (t) => t.id === track.id && (track.history_id == null || t.history_id === track.history_id) && (track.playlist_track_id == null || t.playlist_track_id === track.playlist_track_id);
      const rawList = trackList || (queue.some(matchesEntry) ? queue : [track]);
      const list = rawList.filter(isPlayableTrack);
      if (list.length === 0) return;
      const idx = list.findIndex(matchesEntry);
      const targetIdx = idx >= 0 ? idx : 0;
      const activeTrack = list[targetIdx];
      const isSameTrack = currentTrack?.id != null && currentTrack.id === activeTrack.id && matchesEntry(currentTrack);

      restoringRef.current = false;
      pendingSeekRef.current = null;
      cancelServerSeek();
      cancelOutgoingTail();
      setOrder(shuffleOrder(list.length, targetIdx));
      setQueue(list);
      setQueueIndex(targetIdx);

      if (isSameTrack) {
        const el = audioRef.current;
        if (el) {
          safePlay(el);
        }
        return;
      }

      resetListening();
      resumeAfterSrcChangeRef.current = null;
      setStreamOffset(0);
      setCurrentTime(0);
      setDuration(Number.isFinite(activeTrack.duration) && activeTrack.duration > 0 ? activeTrack.duration : 0);
      setPlaybackKey((k) => k + 1);
    },
    [queue, currentTrack, safePlay, cancelServerSeek, cancelOutgoingTail, resetListening, setStreamOffset]
  );

  const togglePlay = useCallback(() => {
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) {
      safePlay(el);
    } else {
      cancelServerSeek();
      cancelOutgoingTail();
      resumeAfterSrcChangeRef.current = null;
      playRequestIdRef.current += 1;
      el.pause();
      setIsPlaying(false);
    }
  }, [safePlay, cancelServerSeek, cancelOutgoingTail]);

  const addToQueue = useCallback(
    (track, nextUp = false) => {
      if (!isPlayableTrack(track)) return;
      setQueue((prev) => {
        const insertAt = nextUp && queueIndex >= 0 ? queueIndex + 1 : prev.length;
        return [...prev.slice(0, insertAt), track, ...prev.slice(insertAt)];
      });
      setOrder((prev) => {
        const insertAt = nextUp && queueIndex >= 0 ? queueIndex + 1 : prev.length;
        const mapped = prev.map((i) => i >= insertAt ? i + 1 : i);
        const position = nextUp ? mapped.indexOf(queueIndex) + 1 : mapped.length;
        return [...mapped.slice(0, position), insertAt, ...mapped.slice(position)];
      });
      if (queueIndex === -1) {
        cancelServerSeek();
        cancelOutgoingTail();
        restoringRef.current = false;
        pendingSeekRef.current = null;
        resumeAfterSrcChangeRef.current = null;
        setStreamOffset(0);
        resetListening();
        setCurrentTime(0);
        setDuration(Number.isFinite(track?.duration) && track.duration > 0 ? track.duration : 0);
        setQueueIndex(0);
        setPlaybackKey((k) => k + 1);
      }
    },
    [queueIndex, cancelServerSeek, cancelOutgoingTail, resetListening, setStreamOffset]
  );

  const addManyToQueue = useCallback((tracks, nextUp = false) => {
    const available = tracks.filter(isPlayableTrack);
    if (!available.length) return;
    const count = available.length;
    setQueue((prev) => {
      const insertAt = nextUp && queueIndex >= 0 ? queueIndex + 1 : prev.length;
      return [...prev.slice(0, insertAt), ...available, ...prev.slice(insertAt)];
    });
    setOrder((prev) => {
      const insertAt = nextUp && queueIndex >= 0 ? queueIndex + 1 : prev.length;
      const mapped = prev.map((i) => (i >= insertAt ? i + count : i));
      const position = nextUp && queueIndex >= 0 ? mapped.indexOf(queueIndex) + 1 : mapped.length;
      const inserted = available.map((_, i) => insertAt + i);
      return [...mapped.slice(0, position), ...inserted, ...mapped.slice(position)];
    });
    if (queueIndex < 0) {
      cancelServerSeek();
      cancelOutgoingTail();
      restoringRef.current = false;
      pendingSeekRef.current = null;
      resumeAfterSrcChangeRef.current = null;
      setStreamOffset(0);
      resetListening();
      setCurrentTime(0);
      setDuration(Number.isFinite(available[0]?.duration) && available[0].duration > 0 ? available[0].duration : 0);
      setQueueIndex(0);
      setPlaybackKey((key) => key + 1);
    }
  }, [queueIndex, cancelServerSeek, cancelOutgoingTail, resetListening, setStreamOffset]);

  const removeFromQueue = useCallback((index) => {
    if (!Number.isInteger(index) || index < 0 || index >= queue.length) return;
    if (queue.length === 1) { clearQueue(); return; }
    setOrder((previous) => previous.filter((i) => i !== index).map((i) => i > index ? i - 1 : i));
    setQueue((previous) => previous.filter((_, i) => i !== index));
    if (index === queueIndex) {
      cancelServerSeek();
      cancelOutgoingTail();
      restoringRef.current = false;
      pendingSeekRef.current = null;
      resumeAfterSrcChangeRef.current = null;
      setStreamOffset(0);
      resetListening();
      setCurrentTime(0);
      const nextIndex = pickNext();
      const previousIndex = pickPrev();
      const target = nextIndex >= 0 && nextIndex !== index ? nextIndex
        : previousIndex >= 0 && previousIndex !== index ? previousIndex : (index === 0 ? 1 : index - 1);
      setQueueIndex(target > index ? target - 1 : target);
      setPlaybackKey((key) => key + 1);
    } else if (index < queueIndex) {
      setQueueIndex((i) => i - 1);
    }
  }, [queue.length, queueIndex, pickNext, pickPrev, clearQueue, cancelServerSeek, cancelOutgoingTail, resetListening, setStreamOffset]);

  const moveInQueue = useCallback((from, to) => {
    if (!Number.isInteger(from) || !Number.isInteger(to) || from === to || from < 0 || to < 0 || from >= queue.length || to >= queue.length) return;
    if (shuffle) {
      // Reordering the shuffled view must not scramble the source album order.
      setOrder(previous => {
        const result = [...previous];
        const fromPosition = result.indexOf(from);
        const toPosition = result.indexOf(to);
        if (fromPosition < 0 || toPosition < 0) return previous;
        result.splice(toPosition, 0, result.splice(fromPosition, 1)[0]);
        return result;
      });
      return;
    }
    const indices = queue.map((_, index) => index);
    indices.splice(to, 0, indices.splice(from, 1)[0]);
    setQueue(indices.map(index => queue[index]));
    setQueueIndex(indices.indexOf(queueIndex));
    setOrder(previous => previous.map(index => indices.indexOf(index)));
  }, [queue, queueIndex, shuffle]);

  const clearUpcoming = useCallback(() => {
    const position = queueOrder.indexOf(queueIndex);
    if (position < 0) return;
    const keep = queueOrder.slice(0, position + 1);
    const kept = new Set(keep);
    const indices = queue.map((_, index) => index).filter(index => kept.has(index));
    setQueue(indices.map(index => queue[index]));
    setQueueIndex(indices.indexOf(queueIndex));
    setOrder(keep.map(index => indices.indexOf(index)));
  }, [queue, queueIndex, queueOrder]);

  // Keep writes bounded during playback, and flush the exact position on pause/reload/exit.
  const sessionRef = useRef(null);
  sessionRef.current = { queue, queueIndex, currentTime, repeat, shuffle, order, scrobbled: scrobbledRef.current, listenedSeconds: listeningRef.current.seconds, eventId: listeningRef.current.eventId, startedAt: listeningRef.current.startedAt, lastfmConnection: listeningRef.current.lastfmConnection, lastfmQueued: listeningRef.current.lastfmQueued, nowPlayingSent: Boolean(listeningRef.current.nowPlayingSent) };
  const persist = useCallback(() => {
    try {
      const state = sessionRef.current;
      if (!state.queue.length) localStorage.removeItem(sessionKey);
      else localStorage.setItem(sessionKey, JSON.stringify({
        ...state,
        currentTime: readLivePosition(),
        scrobbled: scrobbledRef.current,
        listenedSeconds: listeningRef.current.seconds,
        eventId: listeningRef.current.eventId,
        startedAt: listeningRef.current.startedAt,
        lastfmConnection: listeningRef.current.lastfmConnection,
        lastfmQueued: listeningRef.current.lastfmQueued,
        nowPlayingSent: Boolean(listeningRef.current.nowPlayingSent),
      }));
    } catch { /* Full or unavailable browser storage must not interrupt playback. */ }
  }, [sessionKey, readLivePosition]);
  const timeBucket = Math.floor(currentTime / 5);
  useEffect(persist, [persist, queue, queueIndex, repeat, shuffle, order, isPlaying, timeBucket]);
  useEffect(() => {
    window.addEventListener('beforeunload', persist);
    window.addEventListener('pagehide', persist);
    return () => {
      persist();
      window.removeEventListener('beforeunload', persist);
      window.removeEventListener('pagehide', persist);
    };
  }, [persist]);

  useEffect(() => {
    if (typeof sleepUntil !== 'number') return;
    const timer = setTimeout(() => {
      cancelServerSeek();
      cancelOutgoingTail();
      resumeAfterSrcChangeRef.current = null;
      playRequestIdRef.current += 1;
      audioRef.current?.pause();
      setIsPlaying(false);
      setSleepUntil(null);
    }, Math.max(0, sleepUntil - Date.now()));
    return () => clearTimeout(timer);
  }, [sleepUntil, cancelServerSeek, cancelOutgoingTail]);

  // React cleanly when the user changes Audio Quality in Settings without losing playback position or scrobble progress.
  useEffect(() => {
    return onAudioQualityChanged((nextQuality) => {
      cancelServerSeek();
      const el = audioRef.current;
      const wasPlaying = Boolean(resumeAfterSrcChangeRef.current || (el && !el.paused));
      const pos = readLivePosition();
      preloadedRef.current = { deck: 1 - activeDeckRef.current, trackId: null, queueIndex: -1 };
      setStandbyTrackId(null);
      if (currentTrack) {
        const prevProfile = activeStreamProfileRef.current;
        const nextProfile = resolveTrackStreamProfile(currentTrack, nextQuality, streamCapabilities);
        const profileChanged = prevProfile.transcoded !== nextProfile.transcoded
          || prevProfile.params?.format !== nextProfile.params?.format
          || prevProfile.params?.bitrate !== nextProfile.params?.bitrate;
        if (profileChanged) {
          resumeAfterSrcChangeRef.current = wasPlaying;
          if (nextProfile.transcoded) {
            pendingSeekRef.current = null;
            setStreamOffset(pos > 0.5 ? pos : 0);
          } else {
            setStreamOffset(0);
            pendingSeekRef.current = pos > 0.5 ? pos : null;
          }
        }
      }
      setAudioQuality(nextQuality);
    });
  }, [currentTrack, streamCapabilities, readLivePosition, setStreamOffset, cancelServerSeek]);

  // Preload the next queued track into the standby audio deck for 0ms gapless transitions.
  const nextQueueIndex = pickNext();
  const nextTrack = nextQueueIndex >= 0 ? queue[nextQueueIndex] : null;
  useEffect(() => {
    if (outgoingCleanupRef.current) return undefined;
    const standbyIdx = 1 - activeDeck;
    if (!currentTrack || !nextTrack || repeat === 'one' || sleepUntil === 'track' || String(nextTrack.id) === String(currentTrack.id)) {
      preloadedRef.current = { deck: standbyIdx, trackId: null, queueIndex: -1 };
      setStandbyTrackId((prev) => (prev !== null ? null : prev));
      return undefined;
    }
    const nextNeedsTranscode = resolveTrackStreamProfile(nextTrack, audioQuality, streamCapabilities).transcoded;
    // Avoid kicking off background FFmpeg transcodes while paused or during rapid track skipping.
    if (nextNeedsTranscode && !isPlaying) return undefined;
    const loadStandby = () => {
      if (outgoingCleanupRef.current) return;
      preloadedRef.current = { deck: standbyIdx, trackId: nextTrack.id, queueIndex: nextQueueIndex };
      setStandbyTrackId(nextTrack.id);
    };
    const remaining = duration > 0 ? duration - currentTime : Infinity;
    const delayMs = remaining <= 25 ? 0 : (nextNeedsTranscode ? 3000 : 1200);
    if (delayMs === 0) {
      loadStandby();
      return undefined;
    }
    const timer = setTimeout(loadStandby, delayMs);
    return () => clearTimeout(timer);
  }, [currentTrack?.id, nextTrack?.id, nextQueueIndex, activeDeck, repeat, sleepUntil, isPlaying, audioQuality, streamCapabilities, tailCleanupSeq]);

  // Start playback and reset per-play state when active track or playbackKey changes
  useEffect(() => {
    if (!currentTrack) {
      resetListening();
      setCurrentTime(0);
      setDuration(0);
      setIsPlaying(false);
      return;
    }

    if (swappedRef.current) {
      swappedRef.current = false;
      return;
    }

    if (restoringRef.current) {
      setDuration(currentTrack.duration || 0);
      return;
    }
    resetListening();
    setCurrentTime(0);
    setDuration(
      Number.isFinite(currentTrack.duration) && currentTrack.duration > 0
        ? currentTrack.duration
        : 0
    );

    const el = audioRef.current;
    if (el) {
      const isTranscoded = Boolean(activeStreamProfileRef.current?.transcoded);
      if (!canRestartInPlace(el, isTranscoded) && typeof el.load === 'function') {
        el.load();
      } else {
        try {
          el.currentTime = 0;
        } catch {}
      }
      safePlay(el);
    }
  }, [currentTrack?.id, playbackKey, safePlay, resetListening]);

  // Audio listeners
  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;

    const isActiveEl = () => mountedRef.current && el === audioRef.current;

    const getEffectiveDuration = () => {
      const offset = streamOffsetRef.current || 0;
      if (offset === 0 && Number.isFinite(el.duration) && el.duration > 0) return el.duration;
      if (Number.isFinite(currentTrack?.duration) && currentTrack.duration > 0) {
        return currentTrack.duration;
      }
      if (Number.isFinite(el.duration) && el.duration > 0) return offset + el.duration;
      return 0;
    };

    const getEffectivePosition = () => {
      const raw = Number.isFinite(el.currentTime) && el.currentTime >= 0 ? el.currentTime : 0;
      return (streamOffsetRef.current || 0) + raw;
    };

    const syncMediaSessionPosition = () => {
      const effDur = getEffectiveDuration();
      if (
        'mediaSession' in navigator &&
        'setPositionState' in navigator.mediaSession &&
        effDur > 0
      ) {
        try {
          const pos = Math.max(0, Math.min(getEffectivePosition(), effDur));
          navigator.mediaSession.setPositionState({
            duration: effDur,
            playbackRate: el.playbackRate || 1,
            position: pos,
          });
        } catch {}
      }
    };

    const onTime = () => {
      if (!isActiveEl()) return;
      if (pendingSeekRef.current !== null && el.readyState === 0) return;
      const cur = getEffectivePosition();
      setCurrentTime(cur);
      const effDur = getEffectiveDuration();
      if (effDur > 0) {
        setDuration(effDur);
      }
      syncMediaSessionPosition();
      // Count only media progress backed by elapsed playback time, excluding seeks.
      const listening = listeningRef.current;
      const now = performance.now();
      if ((!el.paused || el.ended) && !el.seeking) {
        if (!listening.startedAt) listening.startedAt = Math.floor(Date.now() / 1000);
        if (listening.sample) {
          const delta = cur - listening.sample.position;
          const elapsed = (now - listening.sample.wall) / 1000 * (el.playbackRate || 1);
          if (delta > 0) listening.seconds += Math.min(delta, Math.max(0, elapsed));
        }
      }
      const trackDur = Number.isFinite(currentTrack?.duration) && currentTrack.duration > 0 ? currentTrack.duration : 0;
      const scrobbleDur = Math.max(effDur, trackDur);
      // Browser clocks differ by a few milliseconds; allow a completed, fully
      // listened track to reach a user-selected 100% threshold.
      if (el.ended && effDur > 0 && listening.seconds >= effDur - 0.25) listening.seconds = Math.max(listening.seconds, scrobbleDur);
      listening.sample = { position: cur, wall: now };
      if ((!el.paused || el.ended) && !el.seeking) lastfmRef.current?.sample(listening, currentTrack?.id, scrobbleDur);
      if (!scrobbledRef.current && !listening.pending && currentTrack?.id && effDur > 0 &&
          listening.seconds >= Math.min(effDur * 0.5, 30) && Date.now() >= listening.retryAfter) {
        listening.pending = true;
        api.scrobble(currentTrack.id, listening.eventId).then(() => {
          if (!mountedRef.current || listeningRef.current !== listening) return;
          scrobbledRef.current = true;
          listening.pending = false;
          persist();
        }).catch(() => {
          listening.pending = false;
          listening.retryAfter = Date.now() + 5000;
        });
      }
    };

    const onMeta = () => {
      if (!isActiveEl()) return;
      const effDur = getEffectiveDuration();
      if (pendingSeekRef.current !== null && el.readyState !== 0 && effDur > 0) {
        const target = Math.min(pendingSeekRef.current, effDur);
        if (streamOffsetRef.current === 0) {
          if (activeStreamProfileRef.current?.transcoded && (!Number.isFinite(el.duration) || el.seekable.length === 0)) {
            resumeAfterSrcChangeRef.current = !el.paused;
            pendingSeekRef.current = null;
            setStreamOffset(target);
            setCurrentTime(target);
          } else {
            el.currentTime = target;
            setCurrentTime(el.currentTime);
            pendingSeekRef.current = null;
          }
        } else {
          pendingSeekRef.current = null;
        }
      }
      setDuration(effDur);
      syncMediaSessionPosition();
    };

    const finalizeTrackListening = () => {
      const effDur = getEffectiveDuration();
      const listening = listeningRef.current;
      const trackDur = Number.isFinite(currentTrack?.duration) && currentTrack.duration > 0 ? currentTrack.duration : 0;
      const scrobbleDur = Math.max(effDur, trackDur);
      if (effDur > 0 && listening.seconds >= effDur - 0.5) {
        listening.seconds = Math.max(listening.seconds, scrobbleDur);
      }
      lastfmRef.current?.sample(listening, currentTrack?.id, scrobbleDur);
    };

    const getNextReadyCandidate = (minReadyState = 3) => {
      if (!isActiveEl() || el.paused || el.ended || el.seeking || transitionInFlightRef.current) return null;
      if (sleepUntil === 'track' || repeat === 'one') return null;
      const nextIdx = pickNext();
      if (nextIdx < 0) return null;
      const upcoming = queue[nextIdx];
      if (!upcoming || String(upcoming.id) === String(currentTrack?.id)) return null;
      const effDur = getEffectiveDuration();
      if (effDur <= 0 || !Number.isFinite(el.currentTime)) return null;
      const standbyEl = deckElsRef.current[1 - activeDeckRef.current];
      const pre = preloadedRef.current;
      const ready = standbyEl
        && pre.deck === 1 - activeDeckRef.current
        && String(pre.trackId) === String(upcoming.id)
        && (standbyEl.readyState || 0) >= minReadyState;
      if (!ready) return null;
      return { nextIdx, upcoming, effDur, remaining: effDur - getEffectivePosition() };
    };

    let backgroundTimerId = null;
    const clearBackgroundTimer = () => {
      if (backgroundTimerId) {
        clearTimeout(backgroundTimerId);
        backgroundTimerId = null;
      }
    };

    const checkGaplessBoundary = () => {
      const candidate = getNextReadyCandidate(3);
      if (!candidate) return false;
      const lookahead = gaplessLookaheadSec(webAudioRef.current?.ctx);
      if (candidate.remaining > 0 && candidate.remaining <= lookahead) {
        clearBackgroundTimer();
        onTime();
        finalizeTrackListening();
        return performGaplessSwap(candidate.nextIdx, candidate.upcoming, { immediateStopOutgoing: false });
      }
      return false;
    };

    // Schedule an exact timeout in the final 2 seconds so gapless transitions still land cleanly
    // in background tabs where requestAnimationFrame is throttled or suspended.
    const armBackgroundGaplessTimer = () => {
      const candidate = getNextReadyCandidate(3);
      if (!candidate || candidate.remaining > 2.0 || candidate.remaining <= 0) {
        clearBackgroundTimer();
        return;
      }
      const lookahead = gaplessLookaheadSec(webAudioRef.current?.ctx);
      const waitMs = Math.max(0, ((candidate.remaining - lookahead) / (el.playbackRate || 1)) * 1000);
      clearBackgroundTimer();
      backgroundTimerId = setTimeout(() => {
        backgroundTimerId = null;
        if (!isActiveEl() || el.paused || el.ended) return;
        const fresh = getNextReadyCandidate(3);
        if (!fresh) return;
        const freshLookahead = gaplessLookaheadSec(webAudioRef.current?.ctx);
        if (fresh.remaining <= freshLookahead + 0.04) {
          onTime();
          finalizeTrackListening();
          performGaplessSwap(fresh.nextIdx, fresh.upcoming, { immediateStopOutgoing: false });
        }
      }, waitMs);
    };

    const onEnd = () => {
      if (!isActiveEl()) return;
      clearBackgroundTimer();
      cancelServerSeek();
      onTime();
      resetListening();
      if (sleepUntil === 'track') {
        setSleepUntil(null);
        setIsPlaying(false);
        el.pause();
        return;
      }
      if (repeat === 'one') {
        if (streamOffsetRef.current > 0) {
          resumeAfterSrcChangeRef.current = true;
          setStreamOffset(0);
          setCurrentTime(0);
          return;
        }
        if (!canRestartInPlace(el, Boolean(activeStreamProfileRef.current?.transcoded)) && typeof el.load === 'function') {
          el.load();
        } else {
          try {
            el.currentTime = 0;
          } catch {}
        }
        setCurrentTime(0);
        safePlay(el);
        return;
      }
      const nextIdx = pickNext();
      if (nextIdx >= 0) {
        const upcoming = queue[nextIdx];
        if (upcoming && performGaplessSwap(nextIdx, upcoming, { immediateStopOutgoing: true })) {
          return;
        }
        cancelOutgoingTail();
        restoringRef.current = false;
        pendingSeekRef.current = null;
        resumeAfterSrcChangeRef.current = null;
        setStreamOffset(0);
        setCurrentTime(0);
        setQueueIndex(nextIdx);
        setPlaybackKey((k) => k + 1);
      } else {
        playRequestIdRef.current += 1;
        resumeAfterSrcChangeRef.current = null;
        setStreamOffset(0);
        setIsPlaying(false);
        currentTimeRef.current = 0;
        setCurrentTime(0);
        try {
          if (el && Number.isFinite(el.duration) && el.duration > 0) el.currentTime = 0;
        } catch {}
      }
    };

    let boundaryRafId = 0;
    const stopBoundaryWatch = () => {
      clearBackgroundTimer();
      if (boundaryRafId && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(boundaryRafId);
        boundaryRafId = 0;
      }
    };
    const startBoundaryWatch = () => {
      if (boundaryRafId || typeof requestAnimationFrame !== 'function') return;
      const tick = () => {
        boundaryRafId = 0;
        if (!isActiveEl() || el.paused || el.ended) return;
        if (checkGaplessBoundary()) return;
        boundaryRafId = requestAnimationFrame(tick);
      };
      boundaryRafId = requestAnimationFrame(tick);
    };

    const onTimeWithGapless = () => {
      if (!isActiveEl()) return;
      onTime();
      if (!el.paused && !el.ended) armBackgroundGaplessTimer();
    };
    const onPlay = () => {
      if (!isActiveEl()) return;
      listeningRef.current.sample = { position: getEffectivePosition(), wall: performance.now() };
      setIsPlaying(true);
      startBoundaryWatch();
      armBackgroundGaplessTimer();
    };
    const onPlaying = () => {
      if (!isActiveEl()) return;
      const listening = listeningRef.current;
      if (!listening.startedAt) listening.startedAt = Math.floor(Date.now() / 1000);
      const trackDur = Number.isFinite(currentTrack?.duration) && currentTrack.duration > 0 ? currentTrack.duration : 0;
      lastfmRef.current?.sample(listening, currentTrack?.id, Math.max(getEffectiveDuration(), trackDur));
      startBoundaryWatch();
      armBackgroundGaplessTimer();
    };
    const onPause = () => {
      if (!isActiveEl()) return;
      stopBoundaryWatch();
      onTime();
      listeningRef.current.sample = null;
      setIsPlaying(false);
    };
    const onSeeking = () => {
      if (!isActiveEl()) return;
      clearBackgroundTimer();
      listeningRef.current.sample = null;
    };
    const onSeeked = () => {
      if (!isActiveEl()) return;
      listeningRef.current.sample = { position: getEffectivePosition(), wall: performance.now() };
      if (!el.paused) armBackgroundGaplessTimer();
    };
    const onError = () => {
      if (!isActiveEl()) return;
      stopBoundaryWatch();
      if (el.error?.code === 1 || !currentTrack) return;
      playRequestIdRef.current += 1;
      setIsPlaying(false);
      const title = currentTrack.title || currentTrack.file_name || 'track';
      toast(`Playback error: unable to play "${title}"`, 'error');
    };

    el.addEventListener('seeking', onSeeking);
    el.addEventListener('seeked', onSeeked);
    el.addEventListener('timeupdate', onTimeWithGapless);
    el.addEventListener('loadedmetadata', onMeta);
    el.addEventListener('durationchange', onMeta);
    el.addEventListener('ended', onEnd);
    el.addEventListener('play', onPlay);
    el.addEventListener('playing', onPlaying);
    el.addEventListener('pause', onPause);
    el.addEventListener('error', onError);
    if (el.readyState >= 1) onMeta();
    if (!el.paused) {
      if (!listeningRef.current.sample) onSeeked();
      startBoundaryWatch();
      armBackgroundGaplessTimer();
    }

    return () => {
      stopBoundaryWatch();
      el.removeEventListener('seeking', onSeeking);
      el.removeEventListener('seeked', onSeeked);
      el.removeEventListener('timeupdate', onTimeWithGapless);
      el.removeEventListener('loadedmetadata', onMeta);
      el.removeEventListener('durationchange', onMeta);
      el.removeEventListener('ended', onEnd);
      el.removeEventListener('play', onPlay);
      el.removeEventListener('playing', onPlaying);
      el.removeEventListener('pause', onPause);
      el.removeEventListener('error', onError);
    };
  }, [currentTrack, activeDeck, queue, repeat, pickNext, safePlay, sleepUntil, performGaplessSwap, resetListening, setStreamOffset, cancelServerSeek, cancelOutgoingTail]);

  const standbyTrack = useMemo(
    () => (standbyTrackId ? queue.find((t) => String(t.id) === String(standbyTrackId)) || null : null),
    [standbyTrackId, queue],
  );
  const standbyStreamProfile = useMemo(
    () => resolveTrackStreamProfile(standbyTrack, audioQuality, streamCapabilities),
    [standbyTrack, audioQuality, streamCapabilities],
  );

  const activeDeckSrc = useMemo(() => {
    if (!currentTrack) return undefined;
    if (!activeStreamProfile.transcoded) return api.streamUrl(currentTrack.id);
    return api.streamUrl(currentTrack.id, {
      ...activeStreamProfile.params,
      ...(streamOffset > 0 ? { t: streamOffset } : {}),
    });
  }, [currentTrack, activeStreamProfile, streamOffset]);

  const standbyDeckSrc = useMemo(() => {
    if (!standbyTrackId) return undefined;
    if (!standbyStreamProfile.transcoded) return api.streamUrl(standbyTrackId);
    return api.streamUrl(standbyTrackId, standbyStreamProfile.params);
  }, [standbyTrackId, standbyStreamProfile]);

  // Resume playback seamlessly after a server-side ?t= seek or mid-track audio quality change.
  useEffect(() => {
    const shouldResume = resumeAfterSrcChangeRef.current;
    if (shouldResume === null) return;
    resumeAfterSrcChangeRef.current = null;
    const el = audioRef.current;
    if (!el || !activeDeckSrc) return;
    if (shouldResume) {
      safePlay(el);
    }
  }, [activeDeckSrc, safePlay]);

  const deck0Src = activeDeck === 0 ? activeDeckSrc : standbyDeckSrc;
  const deck1Src = activeDeck === 1 ? activeDeckSrc : standbyDeckSrc;

  const requestFullPlayerFullscreen = useCallback(() => {
    pendingFullscreenRef.current = true;
    setFullscreenRequestId((id) => id + 1);
  }, []);

  const clearFullPlayerFullscreen = useCallback(() => {
    pendingFullscreenRef.current = false;
  }, []);

  return (
    <PlayerContext.Provider
      value={{
        audioRef,
        streamOffsetRef,
        audioQuality,
        streamCapabilities,
        activeStreamProfile,
        currentTrack,
        queue,
        queueIndex,
        queueOrder,
        setQueueIndex: selectQueueIndex,
        isPlaying,
        currentTime,
        duration,
        volume,
        muted,
        repeat,
        shuffle,
        isLyricsOpen,
        setIsLyricsOpen,
        playerView,
        setPlayerView,
        fullscreenRequestId,
        pendingFullscreenRef,
        requestFullPlayerFullscreen,
        clearFullPlayerFullscreen,
        isQueueOpen,
        setIsQueueOpen,
        playTrack,
        togglePlay,
        seek,
        next,
        prev,
        setVolume,
        toggleMute,
        toggleRepeat,
        toggleShuffle,
        addToQueue,
        addManyToQueue,
        playNext: (track) => addToQueue(track, true),
        playManyNext: (tracks) => addManyToQueue(tracks, true),
        moveInQueue,
        clearUpcoming,
        sleepUntil,
        setSleepTimer: (value) => {
          const minutes = Number(value);
          setSleepUntil(value === 'track' ? 'track' : Number.isFinite(minutes) && minutes > 0 && minutes <= 480 ? Date.now() + minutes * 60000 : null);
        },
        isNowPlayingOpen,
        setIsNowPlayingOpen,
        removeFromQueue,
        clearQueue,
        hasNext: pickNext() >= 0,
        hasPrev: Boolean(currentTrack) && (pickPrev() >= 0 || currentTime > 0),
      }}
    >
      {children}
      {currentTrack && (
        <>
          <audio
            ref={(el) => {
              deckElsRef.current[0] = el;
              if (activeDeckRef.current === 0) {
                audioRef.current = el;
                if (el && !webAudioRef.current?.attached?.has(el)) el.volume = muted ? 0 : volume;
              }
            }}
            onLoadedMetadata={(e) => {
              if (activeDeckRef.current === 0 && !webAudioRef.current?.attached?.has(e.currentTarget)) e.currentTarget.volume = muted ? 0 : volume;
            }}
            onPlay={(e) => {
              if (activeDeckRef.current === 0 && !webAudioRef.current?.attached?.has(e.currentTarget)) e.currentTarget.volume = muted ? 0 : volume;
            }}
            preload="auto"
            className="hidden"
            src={deck0Src}
          />
          <audio
            ref={(el) => {
              deckElsRef.current[1] = el;
              if (activeDeckRef.current === 1) {
                audioRef.current = el;
                if (el && !webAudioRef.current?.attached?.has(el)) el.volume = muted ? 0 : volume;
              }
            }}
            onLoadedMetadata={(e) => {
              if (activeDeckRef.current === 1 && !webAudioRef.current?.attached?.has(e.currentTarget)) e.currentTarget.volume = muted ? 0 : volume;
            }}
            onPlay={(e) => {
              if (activeDeckRef.current === 1 && !webAudioRef.current?.attached?.has(e.currentTarget)) e.currentTarget.volume = muted ? 0 : volume;
            }}
            preload="auto"
            className="hidden"
            src={deck1Src}
          />
        </>
      )}
    </PlayerContext.Provider>
  );
}

export function usePlayer() {
  const ctx = useContext(PlayerContext);
  if (!ctx) throw new Error('usePlayer must be used within PlayerProvider');
  return ctx;
}

export function useOptionalPlayer() {
  return useContext(PlayerContext);
}

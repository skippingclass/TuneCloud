import { Fragment, useEffect, useRef } from 'react';
import { Loader2, Mic2, RefreshCw } from 'lucide-react';
import { usePlayer } from '../../context/PlayerContext.jsx';
import { useOptionalTheme } from '../../context/ThemeContext.jsx';
import { useTrackLyrics } from '../../hooks/useTrackLyrics.js';
import { activeLineIndex } from '../../utils/lyrics.js';
import {
  BLOOM,
  SpicyPlaybackClock,
  bloomLift,
  gradientPosition,
  measureWordSpans,
  sweepEdges,
  wipeStops,
} from '../../utils/spicyBloom.js';

export function LyricsContent({ enabled = true, compact = false, result = null, showSource = true }) {
  const { currentTrack, currentTime, duration, isPlaying, audioRef, seek } = usePlayer();
  const themeCtx = useOptionalTheme();
  const lyricsBlur = !compact && (themeCtx ? themeCtx.lyricsBlur : true);
  const lyricsGlow = !compact && (themeCtx ? themeCtx.lyricsGlow : false);

  const ownResult = useTrackLyrics(currentTrack, enabled && !result);
  const { loading, data, retry } = result || ownResult;
  const empty = !data || data.notFound || !(data.synced ? data.lines?.some(line => line.text?.trim()) : data.text?.trim());
  const active = data?.synced ? activeLineIndex(data.lines, currentTime) : -1;
  const activeLine = useRef(null);
  const scroll = useRef(null);
  const clockRef = useRef(null);
  if (!clockRef.current) clockRef.current = new SpicyPlaybackClock();

  useEffect(() => {
    clockRef.current?.reset();
  }, [currentTrack?.id]);

  const activeLineObj = data?.synced && active >= 0 ? data.lines[active] : null;
  // Only enable word-by-word bloom when the lyric source provides REAL word timestamps (e.g. lrc.red).
  const activeWordTokens = activeLineObj && lyricsGlow
    ? (data.wordLines?.get(activeLineObj.startMs) || null)
    : null;
  const wordBloomActive = Boolean(activeWordTokens && activeWordTokens.length > 0);

  // Scroll smoothly only when the active line changes.
  useEffect(() => {
    const line = activeLine.current;
    const container = scroll.current;
    if (!line || !container) return;
    // Scroll only the lyrics. scrollIntoView would also move the docked panel,
    // hiding its artwork every time the active line changes.
    const top = container.scrollTop + line.getBoundingClientRect().top - container.getBoundingClientRect().top
      - container.clientHeight / 2 + line.clientHeight / 2;
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    container.scrollTo?.({ top: Math.max(0, top), behavior: reducedMotion ? 'instant' : 'smooth' });
  }, [active, currentTrack?.id, compact, enabled]);

  // 1:1 Spicy Lyrics Mobile Bloom sweep: continuous pixel-space light edge + 2-stage smooth clock + damped spring lift.
  useEffect(() => {
    const lineEl = activeLine.current;
    if (!lineEl || !activeLineObj || !wordBloomActive) return undefined;
    const reducedMotion = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const wordEls = Array.from(lineEl.querySelectorAll('.lyrics-word'));
    const wordTokens = activeWordTokens.filter((t) => t.isWord);
    const n = Math.min(wordEls.length, wordTokens.length);
    if (n === 0) return undefined;

    const starts = wordTokens.slice(0, n).map((w) => w.startMs);
    const ends = wordTokens.slice(0, n).map((w) => w.endMs);
    let metrics = measureWordSpans(wordEls, wordTokens);

    const onResize = () => {
      metrics = measureWordSpans(wordEls, wordTokens);
    };
    window.addEventListener?.('resize', onResize);

    const applyFrame = (nowMs) => {
      const audio = audioRef?.current;
      const measuredMs = (audio ? audio.currentTime : currentTime) * 1000;
      const speed = audio?.playbackRate || 1;
      const durMs = ((audio?.duration && Number.isFinite(audio.duration) ? audio.duration : duration) || 0) * 1000;
      const smoothMs = clockRef.current.positionMs(measuredMs, isPlaying, speed, nowMs, durMs);
      const t = smoothMs - BLOOM.POSITION_SHIFT_MS;

      if (reducedMotion || !metrics) {
        for (let i = 0; i < n; i++) {
          const lit = t >= starts[i];
          const el = wordEls[i];
          el.style.setProperty('--w-s1', lit ? '150%' : '-100%');
          el.style.setProperty('--w-s2', lit ? '150%' : '-100%');
          el.style.setProperty('--w-lift', '0px');
          el.style.setProperty('--w-glow', lit ? '0.12' : '0');
        }
        return;
      }

      const { spans, fade, fontSize } = metrics;
      const edges = sweepEdges(spans, starts, ends, fade, t);
      const liftScale = fontSize * BLOOM.LIFT_EM;

      for (let i = 0; i < n; i++) {
        const span = spans[i];
        const pos = gradientPosition(edges[i], span.x, span.w, fade);
        const [s1, s2] = wipeStops(pos, span.boxW, fade);
        const liftPx = -bloomLift(t - starts[i]) * liftScale;

        // Soft halo peaks subtly only while the light edge is crossing this word; zero before start.
        const fillShare = Math.max(0, Math.min(1, (pos + 50) / 150));
        const glowAlpha = fillShare <= 0.01 ? 0 : Math.sin(fillShare * Math.PI) * 0.28 + fillShare * 0.1;

        const el = wordEls[i];
        el.style.setProperty('--w-s1', `${(s1 * 100).toFixed(2)}%`);
        el.style.setProperty('--w-s2', `${(s2 * 100).toFixed(2)}%`);
        el.style.setProperty('--w-lift', `${liftPx.toFixed(2)}px`);
        el.style.setProperty('--w-glow', glowAlpha.toFixed(3));
      }
    };

    applyFrame(typeof performance !== 'undefined' ? performance.now() : Date.now());
    if (!isPlaying || reducedMotion || typeof requestAnimationFrame !== 'function') {
      return () => {
        window.removeEventListener?.('resize', onResize);
      };
    }

    let rafId = 0;
    const tick = (nowMs) => {
      applyFrame(nowMs);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => {
      window.removeEventListener?.('resize', onResize);
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [activeLineObj, activeWordTokens, wordBloomActive, isPlaying, audioRef, currentTime, duration]);

  return (
    <div
      className={`lyrics-content ${compact ? 'is-compact' : ''} ${lyricsBlur ? 'has-blur' : ''} ${wordBloomActive ? 'has-word-bloom' : ''} ${loading ? 'is-loading' : empty ? 'is-empty' : ''}`}
      aria-busy={loading}
    >
      {loading ? (
        <div className="lyrics-message" role="status"><Loader2 size={22} className="animate-spin" /><span>Loading lyrics...</span></div>
      ) : empty ? (
        <div className="lyrics-message"><Mic2 size={26} /><p>No lyrics found for this track.</p><button onClick={retry}><RefreshCw size={13} />Try again</button></div>
      ) : (
        <>
          <div className="lyrics-scroll" ref={scroll}>
            {data.synced ? data.lines.map((line, index) => {
              const isActive = index === active;
              const dist = active >= 0 ? Math.min(Math.abs(index - active), 5) : 0;
              return (
                <div
                  key={index}
                  role="button"
                  tabIndex={0}
                  data-dist={dist}
                  aria-label={line.text || 'Instrumental'}
                  aria-current={isActive ? 'true' : undefined}
                  ref={isActive ? activeLine : null}
                  className={`lyrics-line ${isActive ? 'is-active' : ''} ${active >= 0 && index < active ? 'is-past' : ''}`}
                  onClick={() => seek(line.startMs / 1000)}
                  onKeyDown={event => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      seek(line.startMs / 1000);
                    }
                  }}
                >
                  <p>
                    {isActive && wordBloomActive
                      ? activeWordTokens.map((tok, ti) =>
                          tok.isWord ? (
                            <span key={ti} className="lyrics-word">{tok.text}</span>
                          ) : (
                            <Fragment key={ti}>{tok.text}</Fragment>
                          )
                        )
                      : (line.text || '♪')}
                  </p>
                </div>
              );
            }) : <p className="lyrics-plain">{data.text}</p>}
          </div>
          {showSource && <div className="lyrics-source"><LyricsSource data={data} /></div>}
        </>
      )}
    </div>
  );
}

export function LyricsSource({ data, loading = false }) {
  if (loading || !data || data.notFound) return null;
  return data.source === 'lrc.red'
    ? <a href="https://lrc.red" target="_blank" rel="noopener noreferrer">Lyrics via lrc.red</a>
    : <span>{data.synced ? 'synced via' : 'lyrics via'} {data.source || 'local'}</span>;
}

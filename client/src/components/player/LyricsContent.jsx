import { Fragment, useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { Loader2, Mic2, RefreshCw } from 'lucide-react';
import { usePlayer } from '../../context/PlayerContext.jsx';
import { useOptionalTheme } from '../../context/ThemeContext.jsx';
import { useTrackLyrics } from '../../hooks/useTrackLyrics.js';
import { toast } from '../layout/Toast.jsx';
import { activeLineIndex, groupWordTokens } from '../../utils/lyrics.js';
import {
  BLOOM,
  SpicyPlaybackClock,
  bloomLift,
  dotGroup,
  dotOpacity,
  gradientPosition,
  measureWordSpans,
  sweepEdges,
  wipeStops,
} from '../../utils/spicyBloom.js';

function renderGroupedTokens(groups, wordClass) {
  return groups.map((item, gi) => {
    if (item.type === 'word') {
      return <span key={gi} className={wordClass}>{item.token.text}</span>;
    }
    if (item.type === 'group') {
      return (
        <span key={gi} className="lyrics-word-group">
          {item.tokens.map((tok, ti) => (
            <span key={ti} className={wordClass}>{tok.text}</span>
          ))}
        </span>
      );
    }
    return <Fragment key={gi}>{item.text}</Fragment>;
  });
}

function applySpanSweep(wordEls, starts, ends, metrics, t, reducedMotion, liftMultiplier = 1) {
  const n = Math.min(wordEls.length, starts.length);
  if (n === 0) return;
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
  const liftScale = fontSize * BLOOM.LIFT_EM * liftMultiplier;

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
}

function bgPresence(startMs, endMs, t) {
  const leadIn = 140;
  const attack = 220;
  const release = 340;
  if (t <= startMs - leadIn) return 0;
  if (t < startMs - leadIn + attack) {
    const p = (t - (startMs - leadIn)) / attack;
    return p * p * (3 - 2 * p);
  }
  if (t <= endMs + 80) return 1;
  if (t < endMs + 80 + release) {
    const p = (t - (endMs + 80)) / release;
    const ease = 1 - p * p * (3 - 2 * p);
    return 0.45 + 0.55 * ease;
  }
  return 0.45;
}

async function copyTextToClipboard(text) {
  if (!text) return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  try {
    if (typeof document !== 'undefined' && typeof document.execCommand === 'function') {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return Boolean(ok);
    }
  } catch {}
  return false;
}

export function LyricsContent({ enabled = true, compact = false, result = null, showSource = true, onOpenTools = null }) {
  const { currentTrack, currentTime, duration, isPlaying, audioRef, streamOffsetRef, seek } = usePlayer();
  const themeCtx = useOptionalTheme();
  const lyricsBlur = !compact && (themeCtx ? themeCtx.lyricsBlur : true);
  const lyricsGlow = !compact && (themeCtx ? themeCtx.lyricsGlow : false);
  const lrcRedWordSync = themeCtx ? themeCtx.lrcRedWordSync : false;

  const ownResult = useTrackLyrics(currentTrack, enabled && !result);
  const { loading, data, retry } = result || ownResult;
  const offsetMs = Number(data?.offsetMs || 0) || 0;
  const empty = !data || data.notFound || !(data.synced ? data.lines?.some(line => line.text?.trim()) : data.text?.trim());
  const active = data?.synced ? activeLineIndex(data.lines, Math.max(0, currentTime - offsetMs / 1000)) : -1;
  const activeLine = useRef(null);
  const scroll = useRef(null);
  const clockRef = useRef(null);
  const currentTimeRef = useRef(currentTime);
  currentTimeRef.current = currentTime;
  const applyFrameRef = useRef(null);
  const lastTrackIdRef = useRef(currentTrack?.id);
  const needsInitialSnapRef = useRef(false);
  const suppressSeekRef = useRef(false);
  const clearSelTimerRef = useRef(null);
  const userScrollTimerRef = useRef(null);
  if (!clockRef.current) clockRef.current = new SpicyPlaybackClock();

  useLayoutEffect(() => {
    clockRef.current?.reset();
    if (lastTrackIdRef.current !== currentTrack?.id) {
      lastTrackIdRef.current = currentTrack?.id;
      needsInitialSnapRef.current = true;
    }
    if (needsInitialSnapRef.current && scroll.current) {
      scroll.current.scrollTop = 0;
      scroll.current.scrollTo?.({ top: 0, behavior: 'instant' });
    }
  }, [currentTrack?.id, loading]);

  useEffect(() => () => {
    if (clearSelTimerRef.current) {
      clearTimeout(clearSelTimerRef.current);
      clearSelTimerRef.current = null;
    }
    if (userScrollTimerRef.current) {
      clearTimeout(userScrollTimerRef.current);
      userScrollTimerRef.current = null;
    }
  }, []);

  const markUserScrolling = useCallback(() => {
    const el = scroll.current;
    if (!el || !el.classList) return;
    el.classList.add('is-user-scrolling');
    if (userScrollTimerRef.current) clearTimeout(userScrollTimerRef.current);
    userScrollTimerRef.current = setTimeout(() => {
      userScrollTimerRef.current = null;
      el.classList?.remove?.('is-user-scrolling');
    }, 900);
  }, []);

  const handleLyricsMouseUp = useCallback(() => {
    const sel = typeof window !== 'undefined' ? window.getSelection?.() : null;
    const raw = sel?.toString?.() || '';
    const text = raw.replace(/\n{3,}/g, '\n\n').trim();
    if (!text) return;
    if (sel?.anchorNode && scroll.current && typeof scroll.current.contains === 'function' && !scroll.current.contains(sel.anchorNode)) {
      return;
    }
    suppressSeekRef.current = true;
    copyTextToClipboard(text).then((ok) => {
      if (ok) toast('Copied lyrics', 'success');
    });
    if (clearSelTimerRef.current) clearTimeout(clearSelTimerRef.current);
    clearSelTimerRef.current = setTimeout(() => {
      clearSelTimerRef.current = null;
      try { window.getSelection?.()?.removeAllRanges?.(); } catch {}
      suppressSeekRef.current = false;
    }, 180);
  }, []);

  const activeLineObj = data?.synced && active >= 0 ? data.lines[active] : null;
  const activeIsInterlude = Boolean(activeLineObj?.isInterlude);
  const wordBloomEnabled = lyricsGlow && (data?.source !== 'lrc.red' || lrcRedWordSync);
  // Only enable word-by-word bloom when the lyric source provides REAL word/syllable timestamps (respecting lrc.red toggle).
  const activeWordTokens = activeLineObj && !activeIsInterlude && wordBloomEnabled
    ? (activeLineObj.wordTokens || data.wordLines?.get(activeLineObj.startMs) || null)
    : null;
  const activeBgGroups = !activeIsInterlude && activeLineObj?.background?.length ? activeLineObj.background : null;
  const wordBloomActive = Boolean(activeWordTokens && activeWordTokens.length > 0);
  const groupedActiveTokens = wordBloomActive ? groupWordTokens(activeWordTokens) : null;
  const hasActiveBgAnimation = Boolean(!compact && activeBgGroups && activeBgGroups.length > 0);

  // Scroll smoothly only when the active line changes; snap immediately at the top on track change.
  useEffect(() => {
    const line = activeLine.current;
    const container = scroll.current;
    if (!container) return;
    if (!line) {
      if (needsInitialSnapRef.current && !loading && !empty) {
        container.scrollTop = 0;
        container.scrollTo?.({ top: 0, behavior: 'instant' });
        needsInitialSnapRef.current = false;
      }
      return;
    }
    const snap = needsInitialSnapRef.current;
    needsInitialSnapRef.current = false;
    // Scroll only the lyrics. scrollIntoView would also move the docked panel,
    // hiding its artwork every time the active line changes.
    const top = (container.scrollTop || 0) + (line.getBoundingClientRect?.().top || 0) - (container.getBoundingClientRect?.().top || 0)
      - (container.clientHeight || 0) / 2 + (line.clientHeight || 0) / 2;
    const targetTop = Number.isFinite(top) ? Math.max(0, top) : 0;
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    container.scrollTo?.({ top: targetTop, behavior: snap || reducedMotion ? 'instant' : 'smooth' });
  }, [active, currentTrack?.id, compact, enabled, loading, empty]);

  // 1:1 Spicy Lyrics Mobile Bloom sweep for lead, background vocals, AND musical interlude dots.
  useEffect(() => {
    const lineEl = activeLine.current;
    if (!lineEl || !activeLineObj || (!wordBloomActive && !hasActiveBgAnimation && !activeIsInterlude)) return undefined;
    const reducedMotion = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    const dotsGroupEl = activeIsInterlude ? lineEl.querySelector('.lyrics-dots') : null;
    const dotEls = activeIsInterlude ? Array.from(lineEl.querySelectorAll('.lyrics-dot')) : [];
    const interludeStart = activeIsInterlude ? activeLineObj.startMs : 0;
    const interludeDur = activeIsInterlude ? Math.max(1000, (activeLineObj.endMs || interludeStart + 3000) - interludeStart) : 0;

    const leadEls = wordBloomActive ? Array.from(lineEl.querySelectorAll('.lyrics-word')) : [];
    const leadWords = wordBloomActive ? activeWordTokens.filter((t) => t.isWord) : [];
    const leadN = Math.min(leadEls.length, leadWords.length);
    const leadStarts = leadWords.slice(0, leadN).map((w) => w.startMs);
    const leadEnds = leadWords.slice(0, leadN).map((w) => w.endMs);
    let leadMetrics = leadN > 0 ? measureWordSpans(leadEls, leadWords) : null;

    const bgLineEls = hasActiveBgAnimation ? Array.from(lineEl.querySelectorAll('.lyrics-bg-line')) : [];
    const bgTrackers = bgLineEls.map((el, bi) => {
      const bg = activeBgGroups[bi];
      if (!bg) return null;
      const bgEls = wordBloomEnabled && bg.wordTokens ? Array.from(el.querySelectorAll('.lyrics-bg-word')) : [];
      const bgWords = wordBloomEnabled && bg.wordTokens ? bg.wordTokens.filter((t) => t.isWord) : [];
      const bn = Math.min(bgEls.length, bgWords.length);
      return {
        el,
        startMs: bg.startMs,
        endMs: bg.endMs,
        wordEls: bgEls.slice(0, bn),
        words: bgWords.slice(0, bn),
        starts: bgWords.slice(0, bn).map((w) => w.startMs),
        ends: bgWords.slice(0, bn).map((w) => w.endMs),
        metrics: bn > 0 ? measureWordSpans(bgEls, bgWords) : null,
      };
    }).filter(Boolean);

    if (leadN === 0 && bgTrackers.length === 0 && dotEls.length === 0) return undefined;

    const onResize = () => {
      if (leadN > 0) leadMetrics = measureWordSpans(leadEls, leadWords);
      for (const bg of bgTrackers) {
        if (bg.wordEls.length > 0) bg.metrics = measureWordSpans(bg.wordEls, bg.words);
      }
    };
    window.addEventListener?.('resize', onResize);

    const applyFrame = (nowMs) => {
      const audio = audioRef?.current;
      const streamOff = streamOffsetRef?.current || 0;
      const measuredMs = (audio ? streamOff + audio.currentTime : currentTimeRef.current) * 1000;
      const speed = audio?.playbackRate || 1;
      const audioFullDur = audio?.duration && Number.isFinite(audio.duration) ? streamOff + audio.duration : 0;
      const effDurSec = Math.max(duration || 0, audioFullDur);
      const durMs = effDurSec * 1000;
      const smoothMs = clockRef.current.positionMs(measuredMs, isPlaying, speed, nowMs, durMs);
      const t = smoothMs - offsetMs - BLOOM.POSITION_SHIFT_MS;

      if (activeIsInterlude && dotsGroupEl && dotEls.length > 0) {
        const elapsed = Math.max(0, t - interludeStart);
        if (reducedMotion) {
          dotsGroupEl.style.setProperty('--dot-group-scale', '1');
          dotsGroupEl.style.setProperty('--dot-group-opacity', '0.85');
          for (let i = 0; i < dotEls.length; i++) {
            dotEls[i].style.setProperty('--dot-opacity', '0.85');
            dotEls[i].style.setProperty('--dot-glow', '0');
          }
        } else {
          const grp = dotGroup(elapsed, interludeDur);
          dotsGroupEl.style.setProperty('--dot-group-scale', grp.scale.toFixed(4));
          dotsGroupEl.style.setProperty('--dot-group-opacity', grp.opacity.toFixed(4));
          for (let i = 0; i < dotEls.length; i++) {
            const op = dotOpacity(elapsed, interludeDur, i, dotEls.length);
            const litShare = Math.max(0, Math.min(1, (op - BLOOM.DOT_DIM) / (BLOOM.DOT_LIT - BLOOM.DOT_DIM)));
            dotEls[i].style.setProperty('--dot-opacity', op.toFixed(4));
            dotEls[i].style.setProperty('--dot-glow', (litShare * 0.55).toFixed(3));
          }
        }
        return;
      }

      if (leadN > 0) {
        applySpanSweep(leadEls, leadStarts, leadEnds, leadMetrics, t, reducedMotion, 1);
      }

      for (const bg of bgTrackers) {
        const presence = reducedMotion
          ? (t >= bg.startMs ? 1 : 0.35)
          : bgPresence(bg.startMs, bg.endMs, t);
        bg.el.style.setProperty('--bg-presence', presence.toFixed(3));
        if (bg.wordEls.length > 0) {
          applySpanSweep(bg.wordEls, bg.starts, bg.ends, bg.metrics, t, reducedMotion, 0.78);
        }
      }
    };

    const resetInlineStyles = () => {
      if (dotsGroupEl) {
        dotsGroupEl.style.removeProperty('--dot-group-scale');
        dotsGroupEl.style.removeProperty('--dot-group-opacity');
      }
      for (const dotEl of dotEls) {
        dotEl.style.removeProperty('--dot-opacity');
        dotEl.style.removeProperty('--dot-glow');
      }
      for (const bg of bgTrackers) {
        bg.el.style.removeProperty('--bg-presence');
      }
    };

    applyFrameRef.current = applyFrame;
    applyFrame(typeof performance !== 'undefined' ? performance.now() : Date.now());
    if (!isPlaying || reducedMotion || typeof requestAnimationFrame !== 'function') {
      return () => {
        if (applyFrameRef.current === applyFrame) applyFrameRef.current = null;
        window.removeEventListener?.('resize', onResize);
        resetInlineStyles();
      };
    }

    let rafId = 0;
    const tick = (nowMs) => {
      applyFrame(nowMs);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => {
      if (applyFrameRef.current === applyFrame) applyFrameRef.current = null;
      window.removeEventListener?.('resize', onResize);
      if (rafId) cancelAnimationFrame(rafId);
      resetInlineStyles();
    };
  }, [activeLineObj, activeIsInterlude, activeWordTokens, activeBgGroups, wordBloomActive, hasActiveBgAnimation, wordBloomEnabled, isPlaying, audioRef, streamOffsetRef, duration, offsetMs]);

  // Repaint paused / reduced-motion scrub updates without tearing down RAF or re-measuring spans on every timeupdate.
  useEffect(() => {
    if (isPlaying) return;
    applyFrameRef.current?.(typeof performance !== 'undefined' ? performance.now() : Date.now());
  }, [currentTime, isPlaying]);

  return (
    <div
      className={`lyrics-content ${compact ? 'is-compact' : ''} ${lyricsBlur ? 'has-blur' : ''} ${wordBloomActive ? 'has-word-bloom' : ''} ${loading ? 'is-loading' : empty ? 'is-empty' : ''}`}
      aria-busy={loading}
    >
      {loading ? (
        <div className="lyrics-message" role="status"><Loader2 size={22} className="animate-spin" /><span>Loading lyrics...</span></div>
      ) : empty ? (
        <div className="lyrics-message">
          <Mic2 size={26} />
          <p>No lyrics found for this track.</p>
          <div className="lyrics-empty-actions">
            <button onClick={retry}><RefreshCw size={13} />Try again</button>
            {onOpenTools && (
              <button type="button" onClick={() => onOpenTools('match')}>Choose match</button>
            )}
          </div>
        </div>
      ) : (
        <>
          <div key={currentTrack?.id ?? 'none'} className="lyrics-scroll" ref={scroll} onWheel={markUserScrolling} onTouchMove={markUserScrolling} onMouseUp={handleLyricsMouseUp}>
            {data.synced ? data.lines.map((line, index) => {
              const isActive = index === active;
              const dist = active >= 0 ? Math.min(Math.abs(index - active), 5) : 0;
              if (line.isInterlude) {
                return (
                  <div
                    key={index}
                    ref={isActive ? activeLine : null}
                    aria-hidden={!isActive ? 'true' : undefined}
                    aria-label={isActive ? 'Instrumental interlude' : undefined}
                    className={`lyrics-line is-interlude ${isActive ? 'is-active' : ''}`}
                  >
                    <div className="lyrics-dots">
                      <span className="lyrics-dot" />
                      <span className="lyrics-dot" />
                      <span className="lyrics-dot" />
                    </div>
                  </div>
                );
              }
              return (
                <div
                  key={index}
                  role="button"
                  tabIndex={0}
                  data-dist={dist}
                  aria-label={line.text || 'Instrumental'}
                  aria-current={isActive ? 'true' : undefined}
                  ref={isActive ? activeLine : null}
                  className={`lyrics-line ${isActive ? 'is-active' : ''} ${active >= 0 && index < active ? 'is-past' : ''} ${line.opposite ? 'is-opposite' : ''}`}
                  onClick={() => {
                    if (suppressSeekRef.current) {
                      suppressSeekRef.current = false;
                      return;
                    }
                    const selText = typeof window !== 'undefined' ? window.getSelection?.()?.toString?.().trim() : '';
                    if (selText) return;
                    seek(Math.max(0, (line.startMs + offsetMs) / 1000));
                  }}
                  onContextMenu={(event) => {
                    const text = (line.text || '').trim();
                    if (!text) return;
                    event.preventDefault();
                    event.stopPropagation();
                    copyTextToClipboard(text).then((ok) => {
                      if (ok) toast('Copied line', 'success');
                    });
                  }}
                  onKeyDown={event => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      seek(Math.max(0, (line.startMs + offsetMs) / 1000));
                    }
                  }}
                >
                  <p>
                    {isActive && groupedActiveTokens
                      ? renderGroupedTokens(groupedActiveTokens, 'lyrics-word')
                      : (line.text || '♪')}
                  </p>
                  {line.background?.length > 0 && (
                    <span className="lyrics-bg-wrap">
                      {line.background.map((bg, bi) => {
                        const bgBloom = !compact && isActive && wordBloomEnabled && bg.wordTokens?.length > 0;
                        return (
                          <span key={bi} className={`lyrics-bg-line ${bgBloom ? 'has-bloom' : ''}`}>
                            {bgBloom
                              ? renderGroupedTokens(groupWordTokens(bg.wordTokens), 'lyrics-bg-word')
                              : bg.text}
                          </span>
                        );
                      })}
                    </span>
                  )}
                </div>
              );
            }) : <p className="lyrics-plain">{data.text}</p>}
            {!compact && (
              <footer className="lyrics-credits">
                {data.attribution?.songWriters?.length > 0 && (
                  <p className="lyrics-writers">Written by {data.attribution.songWriters.join(', ')}</p>
                )}
                <div className="lyrics-credits-source"><LyricsSource data={data} /></div>
              </footer>
            )}
          </div>
          {showSource && <div className="lyrics-source"><LyricsSource data={data} /></div>}
        </>
      )}
    </div>
  );
}

function ContributorCredit({ contributor }) {
  if (!contributor?.username) return null;
  if (typeof contributor.url === 'string' && contributor.url.startsWith('https://')) {
    return <a href={contributor.url} target="_blank" rel="noopener noreferrer">{contributor.username}</a>;
  }
  return <span>{contributor.username}</span>;
}

const SOURCE_LABELS = {
  amll: { label: 'AMLL TTML DB', href: 'https://github.com/amll-dev/amll-ttml-db' },
  unison: { label: 'Unison', href: 'https://unison.boidu.dev' },
  netease: { label: 'NetEase', href: null },
  kugou: { label: 'KuGou', href: null },
  qqmusic: { label: 'QQ Music', href: null },
  lrclib: { label: 'LRCLIB', href: 'https://lrclib.net' },
  imported: { label: 'imported file', href: null },
};

export function LyricsSource({ data, loading = false }) {
  if (loading || !data || data.notFound) return null;

  if (data.attribution) {
    const { provider, uploader, maker } = data.attribution;
    if (provider === 'apple_music') return <span>Lyrics via Apple Music</span>;
    if (provider === 'spotify') return <span>Lyrics via Spotify</span>;
    if (provider === 'unison') {
      return (
        <span className="lyrics-source-attribution">
          <span>
            Lyrics via <a href="https://unison.boidu.dev" target="_blank" rel="noopener noreferrer">Unison</a>
          </span>
          {uploader?.username && (
            <span>· Curated by <ContributorCredit contributor={uploader} /></span>
          )}
        </span>
      );
    }

    const isCommunity = provider === 'spicy_lyrics';
    const samePerson = Boolean(
      isCommunity && uploader && maker && (
        (uploader.id && maker.id && uploader.id === maker.id) ||
        uploader.username === maker.username
      )
    );

    return (
      <span className="lyrics-source-attribution">
        <span>
          Lyrics via <a href="https://spicylyrics.org" target="_blank" rel="noopener noreferrer">Spicy Lyrics</a>
        </span>
        {isCommunity && samePerson && (
          <span>· Synced &amp; uploaded by <ContributorCredit contributor={uploader} /></span>
        )}
        {isCommunity && !samePerson && maker?.username && (
          <span>· Synced by <ContributorCredit contributor={maker} /></span>
        )}
        {isCommunity && !samePerson && uploader?.username && (
          <span>· Uploaded by <ContributorCredit contributor={uploader} /></span>
        )}
      </span>
    );
  }

  if (data.source === 'lrc.red') {
    return <a href="https://lrc.red" target="_blank" rel="noopener noreferrer">Lyrics via lrc.red</a>;
  }

  const info = SOURCE_LABELS[data.source];
  if (info) {
    return info.href
      ? <span>{data.synced ? 'Lyrics via ' : 'Lyrics via '}<a href={info.href} target="_blank" rel="noopener noreferrer">{info.label}</a></span>
      : <span>{data.synced ? 'synced via' : 'lyrics via'} {info.label}</span>;
  }

  return <span>{data.synced ? 'synced via' : 'lyrics via'} {data.source || 'local'}</span>;
}

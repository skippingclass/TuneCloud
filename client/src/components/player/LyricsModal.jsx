import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { X, Maximize2, Minimize2, Volume2, VolumeX, Heart, SlidersHorizontal, Disc3, Mic2, ListMusic } from 'lucide-react';
import { useDialog } from '../../hooks/useDialog.js';
import { usePlayer } from '../../context/PlayerContext.jsx';
import { LyricsContent } from './LyricsContent.jsx';
import { LyricsToolsPopover } from './LyricsToolsPopover.jsx';
import { FullPlayerQueue } from './FullPlayerQueue.jsx';
import { KawarpAmbience } from './KawarpAmbience.jsx';
import { PlaybackArtwork, PlaybackIdentity, PlaybackTimeline, PlaybackTransport } from './PlaybackDetails.jsx';
import { RangeControl } from './RangeControl.jsx';
import { SleepTimer } from './SleepTimer.jsx';
import { useTrackLyrics } from '../../hooks/useTrackLyrics.js';
import { api } from '../../api.js';
import { useFavorites } from '../../context/FavoritesContext.jsx';

const CHROME_IDLE_MS = 2200;

// A single full-player surface for artwork and lyrics, on both screen sizes.
export function LyricsModal({ onGoToAlbum, onGoToArtist }) {
  const { currentTrack, isPlaying, isLyricsOpen, setIsLyricsOpen, playerView, setPlayerView, fullscreenRequestId, pendingFullscreenRef, volume, muted, toggleMute, setVolume, setIsNowPlayingOpen } = usePlayer();
  const lyrics = useTrackLyrics(currentTrack, isLyricsOpen && playerView === 'lyrics');
  const { isTrackStarred, toggleFavoriteTrack } = useFavorites();
  const coverUrl = currentTrack?.cover_path ? api.coverUrl(currentTrack.cover_path) : null;
  const [fullscreen, setFullscreen] = useState(false);
  const [mobile, setMobile] = useState(() => window.innerWidth < 768);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [toolsTab, setToolsTab] = useState('sync');
  const [chromeVisible, setChromeVisible] = useState(true);
  const artRef = useRef(null);
  const prevArtRectRef = useRef(null);
  const toolsBtnRef = useRef(null);
  const hideTimerRef = useRef(null);
  const headerHoverRef = useRef(false);
  const lastPointerRef = useRef({ x: null, y: null });

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current) {
      clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const scheduleHide = useCallback((delay = CHROME_IDLE_MS) => {
    clearHideTimer();
    if (mobile || toolsOpen || headerHoverRef.current) return;
    hideTimerRef.current = setTimeout(() => {
      hideTimerRef.current = null;
      if (!headerHoverRef.current) setChromeVisible(false);
    }, delay);
  }, [clearHideTimer, mobile, toolsOpen]);

  const revealChrome = useCallback(() => {
    setChromeVisible(true);
    scheduleHide(CHROME_IDLE_MS);
  }, [scheduleHide]);

  const handleMouseMove = useCallback((event) => {
    if (event && typeof event.clientX === 'number' && typeof event.clientY === 'number') {
      const prev = lastPointerRef.current;
      if (prev.x !== null && Math.abs(event.clientX - prev.x) < 2 && Math.abs(event.clientY - prev.y) < 2) {
        return;
      }
      lastPointerRef.current = { x: event.clientX, y: event.clientY };
    }
    revealChrome();
  }, [revealChrome]);

  useEffect(() => {
    if (!isLyricsOpen || mobile || toolsOpen) {
      clearHideTimer();
      setChromeVisible(true);
      return clearHideTimer;
    }
    setChromeVisible(true);
    scheduleHide(CHROME_IDLE_MS);

    const hideImmediately = () => {
      headerHoverRef.current = false;
      lastPointerRef.current = { x: null, y: null };
      clearHideTimer();
      setChromeVisible(false);
    };
    const onWindowMouseOut = (event) => {
      if (!event.relatedTarget && !event.toElement) {
        hideImmediately();
      }
    };
    const docEl = typeof document !== 'undefined' ? document.documentElement : null;
    docEl?.addEventListener?.('mouseleave', hideImmediately);
    window.addEventListener?.('mouseout', onWindowMouseOut);
    window.addEventListener?.('blur', hideImmediately);
    return () => {
      clearHideTimer();
      docEl?.removeEventListener?.('mouseleave', hideImmediately);
      window.removeEventListener?.('mouseout', onWindowMouseOut);
      window.removeEventListener?.('blur', hideImmediately);
    };
  }, [isLyricsOpen, mobile, toolsOpen, playerView, scheduleHide, clearHideTimer]);

  useEffect(() => clearHideTimer, [clearHideTimer]);

  useEffect(() => {
    const resize = () => setMobile(window.innerWidth < 768);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  const switchView = (nextView) => {
    if (nextView === playerView) return;
    if (nextView !== 'lyrics') setToolsOpen(false);
    const artEl = artRef.current;
    if (artEl && typeof artEl.getBoundingClientRect === 'function') {
      const rect = artEl.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) prevArtRectRef.current = rect;
    }
    setPlayerView(nextView);
  };
  useLayoutEffect(() => {
    const prevRect = prevArtRectRef.current;
    prevArtRectRef.current = null;
    const artEl = artRef.current;
    if (!prevRect || !artEl || mobile || !isLyricsOpen) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const nextRect = artEl.getBoundingClientRect();
    if (nextRect.width <= 0 || nextRect.height <= 0) return;
    const dx = (prevRect.left + prevRect.width / 2) - (nextRect.left + nextRect.width / 2);
    const dy = (prevRect.top + prevRect.height / 2) - (nextRect.top + nextRect.height / 2);
    const scale = prevRect.width / nextRect.width;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(scale - 1) < 0.005) return;
    artEl.style.transition = 'none';
    artEl.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(${scale.toFixed(4)})`;
    void artEl.getBoundingClientRect();
    let rafId = 0;
    const clear = () => {
      artEl.style.transition = '';
      artEl.style.transform = '';
    };
    const run = () => {
      artEl.style.transition = 'transform 460ms cubic-bezier(.22, 1, .36, 1)';
      artEl.style.transform = 'translate3d(0, 0, 0) scale(1)';
    };
    if (typeof requestAnimationFrame === 'function') rafId = requestAnimationFrame(run);
    else run();
    const timer = setTimeout(clear, 500);
    return () => {
      if (rafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
      clearTimeout(timer);
      clear();
    };
  }, [playerView, isLyricsOpen, mobile]);
  const close = () => {
    setToolsOpen(false);
    if (document.fullscreenElement === dialog.current) document.exitFullscreen?.().catch(() => {});
    setIsLyricsOpen(false);
  };
  const openTools = (tabName = 'sync') => {
    setToolsTab(tabName);
    setToolsOpen(true);
  };
  const dialog = useDialog(isLyricsOpen && Boolean(currentTrack), () => {
    if (document.fullscreenElement === dialog.current) document.exitFullscreen?.().catch(() => {});
    else setIsLyricsOpen(false);
  });
  const toggleFullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    else dialog.current?.requestFullscreen?.().catch(() => {});
  };
  useLayoutEffect(() => {
    if (!isLyricsOpen || !currentTrack || !pendingFullscreenRef?.current) return;
    pendingFullscreenRef.current = false;
    const node = dialog.current;
    if (node && document.fullscreenElement !== node) {
      node.requestFullscreen?.().catch(() => {});
    }
  }, [isLyricsOpen, currentTrack, fullscreenRequestId, pendingFullscreenRef]);
  const navigate = () => { close(); setIsNowPlayingOpen(false); };
  useEffect(() => {
    if (!isLyricsOpen) return;
    const change = () => setFullscreen(document.fullscreenElement === dialog.current);
    const key = event => {
      if ((event.key === 'f' || event.key === 'F') && !event.ctrlKey && !event.metaKey && !event.altKey &&
        !['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target?.tagName) && !event.target?.isContentEditable) {
        event.preventDefault(); toggleFullscreen();
      }
    };
    change();
    document.addEventListener('fullscreenchange', change);
    window.addEventListener('keydown', key);
    return () => { document.removeEventListener('fullscreenchange', change); window.removeEventListener('keydown', key); };
  }, [isLyricsOpen]);
  useEffect(() => {
    const node = dialog.current;
    return () => { if (node && document.fullscreenElement === node) document.exitFullscreen?.().catch(() => {}); };
  }, [isLyricsOpen]);
  if (!isLyricsOpen || !currentTrack) return null;
  const controls = <>
    <div className="full-player-playback"><PlaybackTransport />{mobile && <PlaybackTimeline />}</div>
    <div className="full-player-tools">
      <div className="full-player-extras"><SleepTimer compact /></div>
    </div>
  </>;
  const starred = isTrackStarred(currentTrack.id);
  const viewMode = playerView === 'lyrics' || playerView === 'queue' ? playerView : 'artwork';
  const hasSidePane = viewMode === 'lyrics' || viewMode === 'queue';
  const dialogLabel = viewMode === 'lyrics' ? 'Lyrics' : viewMode === 'queue' ? 'Play queue' : 'Now playing';
  const chromeHidden = !mobile && !toolsOpen && !chromeVisible;
  const handleChromeEnter = () => {
    headerHoverRef.current = true;
    clearHideTimer();
    setChromeVisible(true);
  };
  const handleChromeLeave = () => {
    headerHoverRef.current = false;
    scheduleHide(CHROME_IDLE_MS);
  };
  return <div ref={dialog} data-autofocus role="dialog" aria-modal="true" aria-label={dialogLabel} tabIndex={-1}
    onMouseMove={!mobile ? handleMouseMove : undefined}
    onMouseLeave={!mobile ? () => { headerHoverRef.current = false; lastPointerRef.current = { x: null, y: null }; scheduleHide(160); } : undefined}
    onKeyDown={!mobile ? revealChrome : undefined}
    className={`full-player font-lyrics ${hasSidePane ? 'show-lyrics' : 'show-artwork'} ${viewMode === 'queue' ? 'show-queue' : ''} ${chromeHidden ? 'is-chrome-hidden' : ''}`}>
    <KawarpAmbience coverUrl={coverUrl} isPlaying={isPlaying} variant="full" className="full-player-ambience" />
    <header className="full-player-header">
      <div className="full-player-source" />
      <div
        className={`player-view-switch is-${viewMode}`}
        role="group"
        aria-label="Player view"
        onMouseEnter={!mobile ? handleChromeEnter : undefined}
        onMouseLeave={!mobile ? handleChromeLeave : undefined}
      >
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => switchView('artwork')}
          aria-pressed={viewMode === 'artwork'}
          aria-label="Artwork"
          title="Artwork"
          data-tooltip="Artwork"
        >
          <Disc3 size={16} aria-hidden="true" />
          <span className="sr-only">Artwork</span>
        </button>
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => switchView('lyrics')}
          aria-pressed={viewMode === 'lyrics'}
          aria-label="Lyrics"
          title="Lyrics"
          data-tooltip="Lyrics"
        >
          <Mic2 size={16} aria-hidden="true" />
          <span className="sr-only">Lyrics</span>
        </button>
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => switchView('queue')}
          aria-pressed={viewMode === 'queue'}
          aria-label="Queue"
          title="Queue"
          data-tooltip="Queue"
        >
          <ListMusic size={16} aria-hidden="true" />
          <span className="sr-only">Queue</span>
        </button>
      </div>
      <div
        className="full-player-header-actions"
        onMouseEnter={!mobile ? handleChromeEnter : undefined}
        onMouseLeave={!mobile ? handleChromeLeave : undefined}
      >
        {playerView === 'lyrics' && (
          <button
            ref={toolsBtnRef}
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            className={`player-icon lyrics-tools-trigger ${toolsOpen ? 'is-open' : ''}`}
            onClick={() => setToolsOpen((v) => !v)}
            aria-label="Lyrics options"
            aria-expanded={toolsOpen}
            title="Lyrics options (sync, match, import)"
          >
            <SlidersHorizontal size={16} />
            {(Boolean(lyrics.data?.manualOverride) || Boolean(lyrics.data?.offsetMs)) && (
              <span className="lyrics-tools-dot" aria-hidden="true" />
            )}
          </button>
        )}
        <button type="button" onMouseDown={(e) => e.preventDefault()} className="player-icon" onClick={toggleFullscreen} aria-label={fullscreen ? 'Exit fullscreen' : 'Enter fullscreen'} title="Fullscreen (F)">
          {fullscreen ? <Minimize2 size={17} /> : <Maximize2 size={17} />}</button>
        <button type="button" onMouseDown={(e) => e.preventDefault()} className="player-icon" onClick={close} aria-label="Close player view" title="Close (Esc)"><X size={19} /></button>
      </div>
      {playerView === 'lyrics' && (
        <LyricsToolsPopover
          open={toolsOpen}
          initialTab={toolsTab}
          onClose={() => setToolsOpen(false)}
          track={currentTrack}
          lyricsData={lyrics.data}
          onLiveOffset={lyrics.setLiveOffset}
          anchorRef={toolsBtnRef}
        />
      )}
    </header>
    <main className="full-player-main">
      <div className="full-player-art" ref={artRef}>
        <div className={`full-player-cover ${isPlaying ? 'is-playing' : 'is-paused'}`}>
          <PlaybackArtwork />
          {!mobile && <div className="full-player-cover-controls" aria-label="Playback controls">
            <button className={`full-player-cover-heart ${starred ? 'is-active' : ''}`} onClick={() => toggleFavoriteTrack(currentTrack.id)}
              aria-label={starred ? 'Unlike track' : 'Like track'} aria-pressed={starred}><Heart size={20} fill={starred ? 'currentColor' : 'none'} /></button>
            <div className="full-player-volume">
              <div className="full-player-vertical-range"><RangeControl label="Volume" value={muted ? 0 : volume} onChange={setVolume} orientation="vertical" valueText={`${Math.round((muted ? 0 : volume) * 100)}%`} /></div>
              <button className="player-icon" onClick={toggleMute} aria-label={muted ? 'Unmute' : 'Mute'}>{muted || volume === 0 ? <VolumeX size={17} /> : <Volume2 size={17} />}</button>
            </div>
            {controls}
          </div>}
        </div>
        {!mobile && <PlaybackTimeline />}
        <PlaybackIdentity showFavorite={mobile} onGoToArtist={onGoToArtist} onGoToAlbum={onGoToAlbum} onNavigate={navigate} />
      </div>
      {viewMode === 'lyrics' && <section className="full-player-lyrics" aria-label="Song lyrics">
        <div className="full-player-lyrics-track"><PlaybackIdentity onGoToArtist={onGoToArtist} onGoToAlbum={onGoToAlbum} onNavigate={navigate} /></div>
        <LyricsContent result={lyrics} showSource={false} onOpenTools={openTools} />
      </section>}
      {viewMode === 'queue' && <FullPlayerQueue />}
    </main>
    {mobile && <footer className="full-player-footer">{controls}</footer>}
  </div>;
}

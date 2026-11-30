import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { X, Maximize2, Minimize2, Volume2, VolumeX, ListMusic, Heart } from 'lucide-react';
import { useDialog } from '../../hooks/useDialog.js';
import { usePlayer } from '../../context/PlayerContext.jsx';
import { LyricsContent } from './LyricsContent.jsx';
import { KawarpAmbience } from './KawarpAmbience.jsx';
import { PlaybackArtwork, PlaybackIdentity, PlaybackTimeline, PlaybackTransport } from './PlaybackDetails.jsx';
import { RangeControl } from './RangeControl.jsx';
import { SleepTimer } from './SleepTimer.jsx';
import { useTrackLyrics } from '../../hooks/useTrackLyrics.js';
import { api } from '../../api.js';
import { useFavorites } from '../../context/FavoritesContext.jsx';

// A single full-player surface for artwork and lyrics, on both screen sizes.
export function LyricsModal({ onGoToAlbum, onGoToArtist }) {
  const { currentTrack, isPlaying, isLyricsOpen, setIsLyricsOpen, playerView, setPlayerView, volume, muted, toggleMute, setVolume, setIsQueueOpen, setIsNowPlayingOpen } = usePlayer();
  const lyrics = useTrackLyrics(currentTrack, isLyricsOpen && playerView === 'lyrics');
  const { isTrackStarred, toggleFavoriteTrack } = useFavorites();
  const coverUrl = currentTrack?.cover_path ? api.coverUrl(currentTrack.cover_path) : null;
  const [fullscreen, setFullscreen] = useState(false);
  const [mobile, setMobile] = useState(() => window.innerWidth < 768);
  const artRef = useRef(null);
  const prevArtRectRef = useRef(null);
  useEffect(() => {
    const resize = () => setMobile(window.innerWidth < 768);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  const switchView = (nextView) => {
    if (nextView === playerView) return;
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
    if (document.fullscreenElement === dialog.current) document.exitFullscreen?.().catch(() => {});
    setIsLyricsOpen(false);
  };
  const dialog = useDialog(isLyricsOpen && Boolean(currentTrack), () => {
    if (document.fullscreenElement === dialog.current) document.exitFullscreen?.().catch(() => {});
    else setIsLyricsOpen(false);
  });
  const toggleFullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    else dialog.current?.requestFullscreen?.().catch(() => {});
  };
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
      <div className="full-player-extras"><SleepTimer compact />
        <button className="player-icon" onClick={() => { close(); setIsNowPlayingOpen(false); setIsQueueOpen(true); }} aria-label="Open queue"><ListMusic size={19} /></button></div>
    </div>
  </>;
  const starred = isTrackStarred(currentTrack.id);
  return <div ref={dialog} role="dialog" aria-modal="true" aria-label={playerView === 'lyrics' ? 'Lyrics' : 'Now playing'} tabIndex={-1}
    className={`full-player font-lyrics ${playerView === 'lyrics' ? 'show-lyrics' : 'show-artwork'}`}>
    <KawarpAmbience coverUrl={coverUrl} isPlaying={isPlaying} variant="full" className="full-player-ambience" />
    <header className="full-player-header">
      <div className="full-player-source" />
      <div className={`player-view-switch ${playerView === 'lyrics' ? 'is-lyrics' : 'is-artwork'}`} role="group" aria-label="Player view">
        <button data-autofocus={playerView === 'artwork' ? true : undefined} onClick={() => switchView('artwork')} aria-pressed={playerView === 'artwork'}>Artwork</button>
        <button data-autofocus={playerView === 'lyrics' ? true : undefined} onClick={() => switchView('lyrics')} aria-pressed={playerView === 'lyrics'}>Lyrics</button>
      </div>
      <div><button className="player-icon" onClick={toggleFullscreen} aria-label={fullscreen ? 'Exit fullscreen' : 'Enter fullscreen'} title="Fullscreen (F)">
        {fullscreen ? <Minimize2 size={19} /> : <Maximize2 size={19} />}</button>
        <button className="player-icon" onClick={close} aria-label="Close player view"><X size={22} /></button></div>
    </header>
    <main className="full-player-main">
      <div className="full-player-art" ref={artRef}>
        <div className="full-player-cover">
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
      {playerView === 'lyrics' && <section className="full-player-lyrics" aria-label="Song lyrics">
        <div className="full-player-lyrics-track"><PlaybackIdentity onGoToArtist={onGoToArtist} onGoToAlbum={onGoToAlbum} onNavigate={navigate} /></div>
        <LyricsContent result={lyrics} showSource={false} />
      </section>}
    </main>
    {mobile && <footer className="full-player-footer">{controls}</footer>}
  </div>;
}

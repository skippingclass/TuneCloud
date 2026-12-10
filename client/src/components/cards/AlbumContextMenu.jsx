import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Play,
  Pause,
  Shuffle,
  ListStart,
  ListPlus,
  FolderPlus,
  Heart,
  Disc,
  User,
  Maximize2,
} from 'lucide-react';
import { api } from '../../api.js';
import { useFavorites } from '../../context/FavoritesContext.jsx';
import { usePlayer } from '../../context/PlayerContext.jsx';
import { shuffled as shuffleTracks } from '../../utils/playback.js';
import { CoverModal } from '../modals/CoverModal.jsx';
import { toast } from '../layout/Toast.jsx';

export const CLOSE_ALBUM_MENUS_EVENT = 'tunecloud:close-album-menus';
const MENU_WIDTH = 224;
const MENU_ESTIMATED_HEIGHT = 360;
const EDGE_MARGIN = 8;

const AlbumActionsContext = createContext(null);

export function AlbumActionsProvider({ value, children }) {
  return <AlbumActionsContext.Provider value={value}>{children}</AlbumActionsContext.Provider>;
}

export function useAlbumActions() {
  return useContext(AlbumActionsContext);
}

export function clampMenuPosition(x, y, width = MENU_WIDTH, height = MENU_ESTIMATED_HEIGHT) {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const left = Math.max(EDGE_MARGIN, Math.min(x, vw - width - EDGE_MARGIN));
  const top = Math.max(EDGE_MARGIN, Math.min(y, vh - height - EDGE_MARGIN));
  return { left, top };
}

export function useAlbumContextMenu({
  album,
  onOpen,
  onPlay,
  onArtistClick,
  onAddToPlaylist,
  tracks = null,
  hideOpenAlbum = false,
} = {}) {
  const menuId = useId();
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState({ left: EDGE_MARGIN, top: EDGE_MARGIN });
  const [coverOpen, setCoverOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const menuRef = useRef(null);
  const anchorPointRef = useRef({ x: EDGE_MARGIN, y: EDGE_MARGIN });
  const mountedRef = useRef(true);
  const actionAbortRef = useRef(null);

  const actions = useAlbumActions();
  const { isAlbumStarred, toggleFavoriteAlbum } = useFavorites();
  const {
    currentTrack,
    isPlaying,
    playTrack,
    togglePlay,
    addManyToQueue,
    playManyNext,
  } = usePlayer();

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      actionAbortRef.current?.abort();
    };
  }, []);

  const rawAlbumId = album?.album_id ?? album?.id ?? null;
  const albumId = typeof rawAlbumId === 'number' && Number.isInteger(rawAlbumId) && rawAlbumId > 0
    ? rawAlbumId
    : (typeof rawAlbumId === 'string' && /^[1-9]\d*$/.test(rawAlbumId) ? Number(rawAlbumId) : null);
  const hasProvidedTracks = Array.isArray(tracks) && tracks.length > 0;
  const starred = albumId != null ? isAlbumStarred(albumId) : false;

  const isCurrentAlbum = Boolean(
    album &&
    currentTrack &&
    (currentTrack.album_id != null && albumId != null
      ? String(currentTrack.album_id) === String(albumId)
      : album.title && currentTrack.album === album.title)
  );
  const isCurrentAlbumPlaying = isCurrentAlbum && isPlaying;

  const closeMenu = useCallback(() => setMenuOpen(false), []);

  const openContextMenu = useCallback(
    (e) => {
      if (!album || (albumId == null && !hasProvidedTracks)) return;
      e.preventDefault();
      e.stopPropagation();
      const x = typeof e.clientX === 'number' ? e.clientX : EDGE_MARGIN;
      const y = typeof e.clientY === 'number' ? e.clientY : EDGE_MARGIN;
      anchorPointRef.current = { x, y };
      setMenuPos(clampMenuPosition(x, y));
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        try {
          window.dispatchEvent(new CustomEvent(CLOSE_ALBUM_MENUS_EVENT, { detail: menuId }));
        } catch {}
      }
      setMenuOpen(true);
    },
    [album, albumId, hasProvidedTracks, menuId]
  );

  useLayoutEffect(() => {
    if (!menuOpen || !menuRef.current || typeof menuRef.current.getBoundingClientRect !== 'function') return;
    const rect = menuRef.current.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      const { x, y } = anchorPointRef.current;
      const next = clampMenuPosition(x, y, rect.width, rect.height);
      setMenuPos((prev) => (prev.left === next.left && prev.top === next.top ? prev : next));
    }
  }, [menuOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    const handleMouseDown = (e) => {
      if (menuRef.current && !menuRef.current.contains(e.target)) {
        setMenuOpen(false);
      }
    };
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setMenuOpen(false);
      }
    };
    const handleScroll = (e) => {
      if (menuRef.current && menuRef.current.contains(e.target)) return;
      setMenuOpen(false);
    };
    const handleOtherMenu = (e) => {
      if (e.detail !== menuId) setMenuOpen(false);
    };

    menuRef.current?.querySelector?.('button:not(:disabled)')?.focus?.({ preventScroll: true });
    document.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('scroll', handleScroll, true);
    window.addEventListener(CLOSE_ALBUM_MENUS_EVENT, handleOtherMenu);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', handleScroll, true);
      window.removeEventListener(CLOSE_ALBUM_MENUS_EVENT, handleOtherMenu);
    };
  }, [menuOpen, menuId]);

  const loadPlayableTracks = useCallback(async (signal) => {
    if (Array.isArray(tracks) && tracks.length > 0) {
      const playable = tracks.filter((t) => t && t.available !== false);
      if (playable.length === 0) {
        toast('No playable tracks in this album', 'warning');
        return null;
      }
      return playable;
    }
    if (albumId == null) return null;
    const data = await api.album(albumId, { signal });
    const list = Array.isArray(data) ? data : data?.tracks || [];
    const playable = list.filter((t) => t && t.available !== false);
    if (playable.length === 0) {
      toast('No playable tracks in this album', 'warning');
      return null;
    }
    return playable;
  }, [albumId, tracks]);

  const runAsync = useCallback(
    async (fn, errorLabel) => {
      if (busy) return;
      closeMenu();
      actionAbortRef.current?.abort();
      const controller = new AbortController();
      actionAbortRef.current = controller;
      setBusy(true);
      try {
        await fn(controller.signal);
      } catch (err) {
        if (err?.name === 'AbortError' || controller.signal.aborted || !mountedRef.current) return;
        toast(`${errorLabel}: ${err?.message || 'Try again'}`, 'error');
      } finally {
        if (mountedRef.current && actionAbortRef.current === controller) setBusy(false);
      }
    },
    [busy, closeMenu]
  );

  const handlePlay = (e) => {
    e.stopPropagation();
    if (isCurrentAlbum) {
      closeMenu();
      togglePlay();
      return;
    }
    if (onPlay) {
      closeMenu();
      onPlay(album);
      return;
    }
    runAsync(async (signal) => {
      const playable = await loadPlayableTracks(signal);
      if (playable && !signal.aborted && mountedRef.current) playTrack(playable[0], playable);
    }, 'Could not play album');
  };

  const handleShuffle = (e) => {
    e.stopPropagation();
    runAsync(async (signal) => {
      const playable = await loadPlayableTracks(signal);
      if (!playable || signal.aborted || !mountedRef.current) return;
      const mixed = shuffleTracks(playable);
      playTrack(mixed[0], mixed);
    }, 'Could not shuffle album');
  };

  const handlePlayNext = (e) => {
    e.stopPropagation();
    runAsync(async (signal) => {
      const playable = await loadPlayableTracks(signal);
      if (!playable || signal.aborted || !mountedRef.current) return;
      playManyNext(playable);
      toast(`Playing "${album.title || 'Album'}" next`, 'success');
    }, 'Could not queue album');
  };

  const handleAddToQueue = (e) => {
    e.stopPropagation();
    runAsync(async (signal) => {
      const playable = await loadPlayableTracks(signal);
      if (!playable || signal.aborted || !mountedRef.current) return;
      addManyToQueue(playable);
      toast(`Added "${album.title || 'Album'}" to queue`, 'success');
    }, 'Could not queue album');
  };

  const resolvedAddToPlaylist = onAddToPlaylist || actions?.onAddToPlaylist;
  const resolvedOpenAlbum = onOpen || actions?.onGoToAlbum;
  const resolvedGoToArtist = onArtistClick || actions?.onGoToArtist;

  const handleAddToPlaylist = (e) => {
    e.stopPropagation();
    if (!resolvedAddToPlaylist) return;
    runAsync(async (signal) => {
      const playable = await loadPlayableTracks(signal);
      if (!playable || signal.aborted || !mountedRef.current) return;
      resolvedAddToPlaylist(playable);
    }, 'Could not load album tracks');
  };

  const handleFavorite = (e) => {
    e.stopPropagation();
    closeMenu();
    if (albumId != null) toggleFavoriteAlbum(albumId);
  };

  const handleOpenAlbum = (e) => {
    e.stopPropagation();
    closeMenu();
    resolvedOpenAlbum?.({ ...album, id: albumId });
  };

  const handleGoToArtist = (e) => {
    e.stopPropagation();
    closeMenu();
    resolvedGoToArtist?.({ id: album.artist_id, name: album.artist });
  };

  const handleViewCover = (e) => {
    e.stopPropagation();
    closeMenu();
    if (album?.cover_path) setCoverOpen(true);
  };

  const handleMenuKeyDown = (event) => {
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      closeMenu();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const items = Array.from(menuRef.current?.querySelectorAll('button:not(:disabled)') || []);
    if (!items.length) return;
    event.preventDefault();
    const index = items.indexOf(document.activeElement);
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
        ? items.length - 1
        : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next].focus();
  };

  const canOpenAlbum = !hideOpenAlbum && albumId != null && Boolean(resolvedOpenAlbum);
  const canGoToArtist = Boolean((album?.artist || album?.artist_id != null) && resolvedGoToArtist);
  const canViewCover = Boolean(album?.cover_path);
  const hasSecondaryLinks = canOpenAlbum || canGoToArtist || canViewCover;

  const portalTarget =
    typeof document !== 'undefined' ? document.fullscreenElement || document.body : null;

  const menuElement = (
    <>
      {menuOpen &&
        album &&
        portalTarget &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label={`Actions for ${album.title || 'Album'}`}
            onKeyDown={handleMenuKeyDown}
            onClick={(e) => e.stopPropagation()}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
            className="track-context-menu album-context-menu fixed glass-panel rounded-2xl py-1.5 min-w-[224px] z-[200] shadow-glass border border-white/[0.1] animate-fade-in"
            style={{ top: menuPos.top, left: menuPos.left }}
          >
            <div className="track-context-heading album-context-heading">
              <span className="album-context-title">{album.title || 'Album'}</span>
              {album.artist && <span className="album-context-artist">{album.artist}</span>}
            </div>

            <button type="button" role="menuitem" onClick={handlePlay} className="track-context-action">
              {isCurrentAlbumPlaying ? <Pause size={15} /> : <Play size={15} />}
              <span>{isCurrentAlbumPlaying ? 'Pause' : isCurrentAlbum ? 'Resume' : 'Play Album'}</span>
            </button>

            <button type="button" role="menuitem" disabled={busy} onClick={handleShuffle} className="track-context-action">
              <Shuffle size={15} />
              <span>Shuffle Play</span>
            </button>

            <button type="button" role="menuitem" disabled={busy} onClick={handlePlayNext} className="track-context-action">
              <ListStart size={15} />
              <span>Play Next</span>
            </button>

            <button type="button" role="menuitem" disabled={busy} onClick={handleAddToQueue} className="track-context-action">
              <ListPlus size={15} />
              <span>Add to Queue</span>
            </button>

            {(resolvedAddToPlaylist || albumId != null) && <div className="h-px bg-white/[0.06] my-1" />}

            {resolvedAddToPlaylist && (
              <button
                type="button"
                role="menuitem"
                disabled={busy}
                onClick={handleAddToPlaylist}
                className="track-context-action"
              >
                <FolderPlus size={15} />
                <span>Add to Playlist</span>
              </button>
            )}

            {albumId != null && (
              <button type="button" role="menuitem" onClick={handleFavorite} className="track-context-action">
                <Heart size={15} className={starred ? 'fill-current' : ''} />
                <span>{starred ? 'Remove from Favorites' : 'Like Album'}</span>
              </button>
            )}

            {hasSecondaryLinks && <div className="h-px bg-white/[0.06] my-1" />}

            {canOpenAlbum && (
              <button type="button" role="menuitem" onClick={handleOpenAlbum} className="track-context-action">
                <Disc size={15} />
                <span>Open Album</span>
              </button>
            )}

            {canGoToArtist && (
              <button type="button" role="menuitem" onClick={handleGoToArtist} className="track-context-action">
                <User size={15} />
                <span>Go to Artist</span>
              </button>
            )}

            {canViewCover && (
              <button type="button" role="menuitem" onClick={handleViewCover} className="track-context-action">
                <Maximize2 size={15} />
                <span>View Cover</span>
              </button>
            )}
          </div>,
          portalTarget
        )}
      {coverOpen && album?.cover_path && (
        <CoverModal
          albumId={albumId}
          coverPath={album.cover_path}
          title={album.title}
          artist={album.artist}
          year={album.year}
          onClose={() => setCoverOpen(false)}
        />
      )}
    </>
  );

  return { onContextMenu: openContextMenu, menuElement };
}

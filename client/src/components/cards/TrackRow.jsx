import { useState, useRef, useEffect, useLayoutEffect, useId } from 'react';
import { createPortal } from 'react-dom';
import { Play, Pause, Heart, MoreVertical, Disc, User, Edit3, ListPlus, ListStart, FolderPlus, Trash2 } from 'lucide-react';
import { useFavorites } from '../../context/FavoritesContext.jsx';
import { usePlayer } from '../../context/PlayerContext.jsx';
import { ArtistLinks } from '../common/ArtistLinks.jsx';
import { CLOSE_ALBUM_MENUS_EVENT, clampMenuPosition } from './AlbumContextMenu.jsx';
import { api } from '../../api.js';
import { lastfmChanged } from '../../utils/lastfm.js';
import { LastfmTrackModal } from '../modals/LastfmTrackModal.jsx';
import { toast } from '../layout/Toast.jsx';

function formatDuration(sec) {
  if (!sec || sec <= 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export function TrackRow({
  track,
  onPlay,
  isPlaying,
  isCurrentTrack,
  index,
  displayIndex,
  user,
  onEditTags,
  onGoToAlbum,
  onGoToArtist,
  onAddToPlaylist,
  onRemoveFromPlaylist,
  reorderControls,
  showAlbum = true,
  showArtist = true,
  showNumber = true,
  albumArtist = null,
  selectionMode = false,
  selected = false,
  onSelect,
  onRowSelect,
  onSelectionKeyDown,
  onContextSelect,
  selectionActions,
}) {
  const menuId = useId();
  const [lastfmOpen, setLastfmOpen] = useState(false);
  const [hover, setHover] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState({ top: 8, left: 8 });
  const btnRef = useRef(null);
  const menuRef = useRef(null);
  const anchorRef = useRef({ x: 8, y: 8 });

  const { isTrackStarred, toggleFavoriteTrack } = useFavorites();
  const { addToQueue, playNext, togglePlay, currentTrack, isPlaying: actuallyPlaying } = usePlayer();
  const isCurrent = isCurrentTrack ?? isPlaying ?? (track.id != null && currentTrack?.id === track.id);
  const isActivelyPlaying = Boolean(isCurrent && actuallyPlaying);
  const hasTrackId = track.id != null;
  const starred = hasTrackId ? isTrackStarred(track.id) : false;
  const isAvailable = track.available !== false;
  const canPlay = hasTrackId && isAvailable;
  const isAdmin = user?.is_admin;
  const canEditTags = ['mp3', 'flac', 'ogg', 'opus', 'm4a', 'wav', 'wma', 'aac'].includes(track.format?.toLowerCase());

  const trackArtist = (track.artist || '').trim();
  const baseArtist = (albumArtist || '').trim();
  const isDifferentArtist = !albumArtist || (trackArtist.toLowerCase() !== baseArtist.toLowerCase());

  useLayoutEffect(() => {
    if (!menuOpen || !menuRef.current || typeof menuRef.current.getBoundingClientRect !== 'function') return;
    const rect = menuRef.current.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      const next = clampMenuPosition(anchorRef.current.x, anchorRef.current.y, rect.width, rect.height);
      setMenuPos((prev) => (prev.left === next.left && prev.top === next.top ? prev : next));
    }
  }, [menuOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    const handler = (e) => {
      if (
        menuRef.current &&
        !menuRef.current.contains(e.target) &&
        btnRef.current &&
        !btnRef.current.contains(e.target)
      ) {
        setMenuOpen(false);
      }
    };
    const escape = (e) => { if (e.key === 'Escape') { setMenuOpen(false); btnRef.current?.focus(); } };
    const onScroll = (e) => {
      if (menuRef.current && menuRef.current.contains(e.target)) return;
      setMenuOpen(false);
    };
    const onOtherMenu = (e) => {
      if (e.detail !== menuId) setMenuOpen(false);
    };
    menuRef.current?.querySelector?.('button:not(:disabled)')?.focus?.({ preventScroll: true });
    document.addEventListener('mousedown', handler);
    window.addEventListener('keydown', escape);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener(CLOSE_ALBUM_MENUS_EVENT, onOtherMenu);
    return () => {
      document.removeEventListener('mousedown', handler);
      window.removeEventListener('keydown', escape);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener(CLOSE_ALBUM_MENUS_EVENT, onOtherMenu);
    };
  }, [menuOpen, menuId]);

  const positionMenu = (x, y) => {
    anchorRef.current = { x, y };
    setMenuPos(clampMenuPosition(x, y, 224, 340));
  };
  const notifyOtherMenus = () => {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      try { window.dispatchEvent(new CustomEvent(CLOSE_ALBUM_MENUS_EVENT, { detail: menuId })); } catch {}
    }
  };
  const openMenu = (e) => {
    e.stopPropagation();
    onContextSelect?.();
    const rect = btnRef.current?.getBoundingClientRect?.();
    const x = rect ? Math.max(8, rect.right - 224) : 8;
    const y = rect ? rect.bottom + 6 : 8;
    positionMenu(x, y);
    if (!menuOpen) notifyOtherMenus();
    setMenuOpen(!menuOpen);
  };
  const openContextMenu = (e) => {
    e.preventDefault();
    e.stopPropagation();
    onContextSelect?.();
    const rect = btnRef.current?.getBoundingClientRect?.();
    const x = typeof e.clientX === 'number' ? e.clientX : (rect ? rect.right - 224 : 8);
    const y = typeof e.clientY === 'number' ? e.clientY : (rect ? rect.bottom + 6 : 8);
    positionMenu(x, y);
    notifyOtherMenus();
    setMenuOpen(true);
  };
  const runSelectionAction = action => event => {
    event.stopPropagation();
    setMenuOpen(false);
    action();
  };
  const multipleSelected = selected && selectionActions?.count > 1;


  const menuKeyDown = event => {
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      setMenuOpen(false);
      btnRef.current?.focus();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const items = Array.from(menuRef.current?.querySelectorAll('button:not(:disabled)') || []);
    if (!items.length) return;
    event.preventDefault();
    const index = items.indexOf(document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
      : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next].focus();
  };

  const handleFavorite = (e) => {
    e.stopPropagation();
    toggleFavoriteTrack(track.id);
  };

  return (
    <tr
      className={`track-row group transition-colors duration-150 select-none ${
        !isAvailable ? 'opacity-50 text-surface-400' : ''
      } ${
        canPlay ? 'hover:bg-white/[0.055] cursor-pointer' : ''
      } ${
        isCurrent ? 'is-playing text-accent font-medium' : 'text-surface-200'
      } ${selected ? 'is-selected' : ''}`}
      aria-selected={onRowSelect ? selected : undefined}
      tabIndex={onRowSelect ? 0 : undefined}
      onClick={event => {
        if (event.target?.closest?.('button, input, a, [role="button"]')) return;
        onRowSelect?.(event);
      }}
      onKeyDown={onSelectionKeyDown}
      onContextMenu={openContextMenu}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onDoubleClick={event => {
        if (selectionMode || event.ctrlKey || event.metaKey || event.shiftKey || event.target?.closest?.('button, input, a, [role="button"]')) return;
        if (canPlay) onPlay?.(track);
        else toast('This track is unavailable: file was not found on disk', 'warning');
      }}
    >
      {/* Track number / Equalizer visualizer / Play button */}
      <td className="px-3 sm:px-4 py-2.5 text-xs sm:text-sm w-12 text-center relative">
        {selectionMode ? <input type="checkbox" checked={selected} onClick={event => { event.stopPropagation(); onSelect?.(track.id, event); }} onChange={() => {}} aria-label={`Select ${track.title || track.file_name}`} className="track-selection-checkbox" /> : <>
        {showNumber && (
          <span
            className={`track-number inline-flex items-center justify-center w-5 h-5 font-medium ${
              isCurrent ? 'text-accent font-semibold' : 'text-surface-500'
            } ${(hover && canPlay) || isActivelyPlaying ? 'invisible' : ''}`}
          >
            {displayIndex != null ? displayIndex : (track.track_number || (index != null ? index + 1 : ''))}
          </span>
        )}
        {isActivelyPlaying && !hover && (
          <span className="track-eq is-playing" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
        )}
        {canPlay && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              if (isCurrent) togglePlay();
              else onPlay?.(track);
            }}
            aria-label={`${isCurrent && actuallyPlaying ? 'Pause' : 'Play'} ${track.title || track.file_name}`}
            className={`track-play absolute inset-0 flex items-center justify-center text-white hover:text-accent transition-opacity ${
              hover || (!showNumber && isCurrent && !isActivelyPlaying)
                ? 'opacity-100'
                : !showNumber && !isActivelyPlaying
                  ? 'opacity-0 group-hover:opacity-100'
                  : 'opacity-0 pointer-events-none'
            }`}
          >
            {isCurrent && actuallyPlaying ? (
              <Pause className="w-4 h-4 fill-current text-accent" />
            ) : (
              <Play className={`w-4 h-4 fill-current ${isCurrent ? 'text-accent' : 'text-white'}`} />
            )}
          </button>
        )}
        </>}
      </td>

      {/* Favorite Heart */}
      <td className="w-8 px-1 py-2 text-center">
        {hasTrackId && (
          <button
            onClick={handleFavorite}
            className={`track-favorite p-2 rounded transition-colors ${
              starred
                ? 'text-accent opacity-100'
                : 'text-surface-500 opacity-0 group-hover:opacity-100 hover:text-accent'
            }`}
            title={starred ? 'Unlike' : 'Like'}
            aria-label={`${starred ? 'Unlike' : 'Like'} ${track.title || track.file_name}`}
            aria-pressed={starred}
          >
            <Heart className={`w-3.5 h-3.5 ${starred ? 'fill-accent' : ''}`} />
          </button>
        )}
      </td>

      {/* Title */}
      <td className="px-3 sm:px-4 py-2.5 text-xs sm:text-sm truncate max-w-xs font-medium">
        <span className={isCurrent ? 'text-accent font-semibold' : (isAvailable ? 'text-surface-100' : 'text-surface-400')}>
          {track.title || track.file_name}
        </span>
        {!isAvailable && (
          <span
            className="ml-2 inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-rose-500/15 text-rose-400 border border-rose-500/30"
            title="File is missing or unavailable on disk"
          >
            Unavailable
          </span>
        )}
        {(track.artist || albumArtist) && (showArtist || isDifferentArtist) && (
          <div className="sm:hidden text-[11px] text-surface-400 truncate mt-0.5">
            <ArtistLinks
              artist={track.artist || albumArtist}
              primaryArtistId={track.artist_id} primaryArtistName={track.primary_artist} albumArtistName={track.album_artist || track.album_artist_credit} artists={track.metadata?.artists || track.artists}
              onGoToArtist={onGoToArtist}
            />
          </div>
        )}
      </td>

      {/* Artist (optional, hidden when showArtist is false) */}
      {showArtist && (
        <td className="px-3 sm:px-4 py-2.5 text-xs sm:text-sm text-surface-400 truncate hidden sm:table-cell">
          {track.artist || albumArtist ? (
            <ArtistLinks
              artist={track.artist || albumArtist}
              primaryArtistId={track.artist_id} primaryArtistName={track.primary_artist} albumArtistName={track.album_artist || track.album_artist_credit} artists={track.metadata?.artists || track.artists}
              onGoToArtist={onGoToArtist}
            />
          ) : (
            <span className="text-surface-600">—</span>
          )}
        </td>
      )}

      {/* Album (optional, hidden on album view) */}
      {showAlbum && (
        <td className="px-3 sm:px-4 py-2.5 text-xs sm:text-sm text-surface-400 truncate hidden md:table-cell">
          {track.album ? (
            track.album_id != null && onGoToAlbum ? (
              <span
                onClick={(e) => {
                  e.stopPropagation();
                  onGoToAlbum({
                    id: track.album_id,
                    title: track.album,
                    artist: track.artist,
                    cover_path: track.album_cover_path || track.cover_path,
                  });
                }}
                className="hover:underline hover:text-white cursor-pointer transition-colors"
                title={`Go to album: ${track.album}`}
              >
                {track.album}
              </span>
            ) : (
              <span>{track.album}</span>
            )
          ) : (
            '—'
          )}
        </td>
      )}

      {/* Duration */}
      <td className="px-3 sm:px-4 py-2.5 text-xs sm:text-sm text-surface-500 text-right font-mono hidden sm:table-cell">
        {formatDuration(track.duration)}
      </td>

      {/* Format */}
      <td className="px-2 py-2.5 text-[10px] text-surface-500 font-bold uppercase hidden lg:table-cell text-center">
        {track.format || ''}
      </td>

      {/* Optional reorder controls (used in playlist details) */}
      {reorderControls && (
        <td className="px-1 py-2 text-center w-14">
          {reorderControls}
        </td>
      )}

      {lastfmOpen && <LastfmTrackModal track={track} onClose={() => setLastfmOpen(false)} />}
      {/* Context menu */}
      <td className="px-2 py-2.5 text-sm w-9 text-right">
        <button
          ref={btnRef}
          aria-label={`Actions for ${track.title || track.file_name}`}
          aria-expanded={menuOpen}
          onClick={openMenu}
          className={`p-1.5 rounded-lg transition-colors text-surface-500 hover:text-white hover:bg-white/[0.06] ${
            menuOpen ? 'text-white bg-white/[0.08]' : ''
          }`}
        >
          <MoreVertical className="w-4 h-4" />
        </button>
      </td>

      {/* Context dropdown menu */}
      {menuOpen &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label={multipleSelected ? `Actions for ${selectionActions.count} selected tracks` : `Actions for ${track.title || track.file_name}`}
            onKeyDown={menuKeyDown}
            onClick={event => event.stopPropagation()}
            onDoubleClick={event => event.stopPropagation()}
            className="track-context-menu fixed glass-panel rounded-2xl py-1.5 min-w-[220px] z-[200] shadow-glass border border-white/[0.1] animate-fade-in"
            style={{ top: menuPos.top, left: menuPos.left, maxHeight: 'calc(100vh - 16px)', overflowY: 'auto' }}
          >
            {multipleSelected ? <>
              <div className="track-context-heading">{selectionActions.count} selected tracks</div>
              <button disabled={!selectionActions.canPlay} onClick={runSelectionAction(selectionActions.play)} className="track-context-action"><Play size={15} /> Play selected</button>
              <button disabled={!selectionActions.canPlay} onClick={runSelectionAction(selectionActions.queue)} className="track-context-action"><ListPlus size={15} /> Add to Queue</button>
              {selectionActions.playlist && <button onClick={runSelectionAction(selectionActions.playlist)} className="track-context-action"><FolderPlus size={15} /> Add to Playlist</button>}
              <button disabled={selectionActions.busy} onClick={runSelectionAction(selectionActions.favorite)} className="track-context-action"><Heart size={15} /> Add to favorites</button>
            </> : <>
            {canPlay && <button onClick={(e) => { e.stopPropagation(); setMenuOpen(false); playNext(track); }} className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs font-medium text-surface-200 hover:bg-white/[0.08] hover:text-white"><ListStart className="w-3.5 h-3.5 text-accent" /><span>Play Next</span></button>}
            {canPlay && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  setMenuOpen(false);
                  addToQueue(track);
                }}
                className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs font-medium text-surface-200 hover:bg-white/[0.08] hover:text-white transition-colors"
              >
                <ListPlus className="w-3.5 h-3.5 text-accent" />
                <span>Add to Queue</span>
              </button>
            )}

            {hasTrackId && onAddToPlaylist && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  setMenuOpen(false);
                  onAddToPlaylist(track);
                }}
                className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs font-medium text-surface-200 hover:bg-white/[0.08] hover:text-white transition-colors"
              >
                <FolderPlus className="w-3.5 h-3.5 text-accent" />
                <span>Add to Playlist</span>
              </button>
            )}

            {onRemoveFromPlaylist && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  setMenuOpen(false);
                  onRemoveFromPlaylist(track);
                }}
                className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs font-medium text-rose-300 hover:bg-rose-500/10 hover:text-rose-200 transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5 text-rose-400" />
                <span>Remove from Playlist</span>
              </button>
            )}

            {track.album_id && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  setMenuOpen(false);
                  onGoToAlbum?.({
                    id: track.album_id,
                    title: track.album,
                    cover_path: track.album_cover_path || track.cover_path,
                  });
                }}
                className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs font-medium text-surface-200 hover:bg-white/[0.08] hover:text-white transition-colors"
              >
                <Disc className="w-3.5 h-3.5 text-accent" />
                <span>Go to Album</span>
              </button>
            )}

            {track.artist && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  setMenuOpen(false);
                  onGoToArtist?.({ id: track.artist_id, name: track.primary_artist || track.artist });
                }}
                className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs font-medium text-surface-200 hover:bg-white/[0.08] hover:text-white transition-colors"
              >
                <User className="w-3.5 h-3.5 text-accent" />
                <span>Go to Artist</span>
              </button>
            )}

            {hasTrackId && (
              <>
                <div className="h-px bg-white/[0.06] my-1" />
                <button className="track-context-action" onClick={() => { setMenuOpen(false); setLastfmOpen(true); }}><Edit3 size={15} />Correct for Last.fm</button>
                <button className="track-context-action" onClick={async () => {
                  setMenuOpen(false);
                  try { const rule = await api.lastfmTrack(track.id); await api.lastfmSaveTrack(track.id, { overrides: rule.overrides, blocked: true }); lastfmChanged(); toast('Track excluded from Last.fm', 'success'); }
                  catch (e) { toast(e.message, 'error'); }
                }}><Trash2 size={15} />Do not scrobble this track</button>
                {track.artist_id && <button className="track-context-action" onClick={async () => {
                  setMenuOpen(false);
                  try { await api.lastfmBlockArtist(track.artist_id, true); lastfmChanged(); toast('Artist excluded from Last.fm', 'success'); }
                  catch (e) { toast(e.message, 'error'); }
                }}><User size={15} />Do not scrobble this artist</button>}
              </>
            )}

            {hasTrackId && isAdmin && canEditTags && (
              <>
                <div className="h-px bg-white/[0.06] my-1" />
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    setMenuOpen(false);
                    onEditTags?.(track);
                  }}
                  className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs font-medium text-surface-200 hover:bg-white/[0.08] hover:text-white transition-colors"
                >
                  <Edit3 className="w-3.5 h-3.5 text-accent" />
                  <span>Edit Tags</span>
                </button>
              </>
            )}
            </>}
          </div>,
          document.fullscreenElement || document.body
        )}
    </tr>
  );
}

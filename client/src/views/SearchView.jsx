import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import {
  Search,
  Disc,
  Users,
  Music2,
  Loader2,
  RefreshCw,
  WifiOff,
  Play,
  Pause,
  Heart,
  MoreVertical,
  ArrowRight,
  X,
  ListStart,
  ListPlus,
  FolderPlus,
  User,
  Edit3,
} from 'lucide-react';
import { api } from '../api.js';
import { TrackRow } from '../components/cards/TrackRow.jsx';
import { AlbumCard } from '../components/cards/AlbumCard.jsx';
import { ArtistCard } from '../components/cards/ArtistCard.jsx';
import { GenrePill } from '../components/cards/GenrePill.jsx';
import { ArtistLinks } from '../components/common/ArtistLinks.jsx';
import { usePlayer } from '../context/PlayerContext.jsx';
import { useFavorites } from '../context/FavoritesContext.jsx';
import { toast } from '../components/layout/Toast.jsx';
import { hasOpenDialog } from '../hooks/useDialog.js';
import {
  loadArtistImageCache,
  saveArtistImageCache,
  getCachedArtistImage,
} from '../utils/artistImages.js';
import {
  pickTopResult,
  loadRecentSearches,
  saveRecentSearch,
  removeRecentSearch,
  clearRecentSearches,
} from '../utils/search.js';

const ALL_SONGS_PREVIEW_LIMIT = 5;
const ALL_ARTISTS_PREVIEW_LIMIT = 6;
const ALL_ALBUMS_PREVIEW_LIMIT = 6;
const TRACKS_TAB_INITIAL_LIMIT = 15;

function formatDuration(sec) {
  if (!sec || sec <= 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function SearchSongRow({
  track,
  onPlay,
  user,
  onEditTags,
  onGoToAlbum,
  onGoToArtist,
  onAddToPlaylist,
}) {
  const { currentTrack, isPlaying, togglePlay, playNext, addToQueue } = usePlayer();
  const { isTrackStarred, toggleFavoriteTrack } = useFavorites();
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState({ top: 0, right: 0 });
  const btnRef = useRef(null);
  const menuRef = useRef(null);

  const isCurrent = currentTrack?.id === track.id;
  const isCurrentPlaying = isCurrent && isPlaying;
  const starred = isTrackStarred(track.id);
  const isAvailable = track.available !== false;
  const canPlay = track.id != null && isAvailable;
  const isAdmin = user?.is_admin;
  const canEditTags = ['mp3', 'flac', 'ogg', 'opus', 'm4a', 'wav', 'wma', 'aac'].includes(
    track.format?.toLowerCase(),
  );

  useEffect(() => {
    if (!menuOpen) return;
    const onOutside = (e) => {
      if (
        menuRef.current &&
        !menuRef.current.contains(e.target) &&
        btnRef.current &&
        !btnRef.current.contains(e.target)
      ) {
        setMenuOpen(false);
      }
    };
    const onEsc = (e) => {
      if (e.key === 'Escape') {
        setMenuOpen(false);
        btnRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onEsc);
    };
  }, [menuOpen]);

  const openMenu = (e) => {
    e.stopPropagation();
    const rect = btnRef.current?.getBoundingClientRect();
    if (rect) {
      setMenuPos({
        top: Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - 320)),
        right: Math.max(8, window.innerWidth - Math.max(228, Math.min(rect.right, window.innerWidth - 8))),
      });
    }
    setMenuOpen((prev) => !prev);
  };

  const handleRowPlay = () => {
    if (!canPlay) return;
    if (isCurrent) togglePlay();
    else onPlay?.(track);
  };

  return (
    <div
      onClick={handleRowPlay}
      className={`search-song-row group ${isCurrent ? 'is-current' : ''} ${!isAvailable ? 'opacity-50' : ''}`}
    >
      <div className="search-song-art">
        {track.cover_path ? (
          <img src={api.coverUrl(track.cover_path)} alt="" loading="lazy" />
        ) : (
          <div className="w-full h-full flex items-center justify-center bg-white/[0.03]">
            <Music2 className="w-4 h-4 text-surface-500" />
          </div>
        )}
        {canPlay && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              handleRowPlay();
            }}
            aria-label={`${isCurrentPlaying ? 'Pause' : 'Play'} ${track.title || track.file_name}`}
            className={`search-song-play ${isCurrentPlaying ? 'is-visible' : ''}`}
          >
            {isCurrentPlaying ? (
              <Pause className="w-4 h-4 fill-white text-white" />
            ) : (
              <Play className="w-4 h-4 fill-white text-white ml-0.5" />
            )}
          </button>
        )}
      </div>

      <div className="min-w-0 flex-1">
        <p
          className={`text-sm font-medium truncate transition-colors ${
            isCurrent ? 'text-accent' : 'text-surface-100 group-hover:text-white'
          }`}
        >
          {track.title || track.file_name}
        </p>
        <div
          className="text-xs text-surface-400 truncate mt-0.5"
          onClick={(e) => e.stopPropagation()}
        >
          {track.artist ? (
            <ArtistLinks
              artist={track.artist}
              primaryArtistId={track.artist_id}
              primaryArtistName={track.primary_artist}
              onGoToArtist={onGoToArtist}
            />
          ) : (
            <span>Unknown artist</span>
          )}
        </div>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            toggleFavoriteTrack(track.id);
          }}
          aria-label={`${starred ? 'Unlike' : 'Like'} ${track.title || track.file_name}`}
          aria-pressed={starred}
          className={`p-1.5 rounded-lg transition-all ${
            starred
              ? 'text-accent opacity-100'
              : 'text-surface-500 opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-accent'
          }`}
          title={starred ? 'Unlike' : 'Like'}
        >
          <Heart className={`w-3.5 h-3.5 ${starred ? 'fill-accent' : ''}`} />
        </button>

        <span className="text-xs text-surface-500 font-mono tabular-nums w-10 text-right">
          {formatDuration(track.duration)}
        </span>

        <button
          ref={btnRef}
          type="button"
          onClick={openMenu}
          aria-label={`Actions for ${track.title || track.file_name}`}
          aria-expanded={menuOpen}
          className={`p-1.5 rounded-lg transition-colors text-surface-500 hover:text-white hover:bg-white/[0.06] ${
            menuOpen ? 'text-white bg-white/[0.08]' : ''
          }`}
        >
          <MoreVertical className="w-4 h-4" />
        </button>
      </div>

      {menuOpen &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label={`Actions for ${track.title || track.file_name}`}
            onClick={(e) => e.stopPropagation()}
            className="track-context-menu fixed glass-panel rounded-2xl py-1.5 min-w-[210px] z-[200] shadow-glass border border-white/[0.1] animate-fade-in"
            style={{ top: menuPos.top, right: menuPos.right }}
          >
            {canPlay && (
              <button
                onClick={() => {
                  setMenuOpen(false);
                  playNext(track);
                }}
                className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs font-medium text-surface-200 hover:bg-white/[0.08] hover:text-white"
              >
                <ListStart className="w-3.5 h-3.5 text-accent" />
                <span>Play Next</span>
              </button>
            )}
            {canPlay && (
              <button
                onClick={() => {
                  setMenuOpen(false);
                  addToQueue(track);
                }}
                className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs font-medium text-surface-200 hover:bg-white/[0.08] hover:text-white"
              >
                <ListPlus className="w-3.5 h-3.5 text-accent" />
                <span>Add to Queue</span>
              </button>
            )}
            {onAddToPlaylist && (
              <button
                onClick={() => {
                  setMenuOpen(false);
                  onAddToPlaylist(track);
                }}
                className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs font-medium text-surface-200 hover:bg-white/[0.08] hover:text-white"
              >
                <FolderPlus className="w-3.5 h-3.5 text-accent" />
                <span>Add to Playlist</span>
              </button>
            )}
            {track.album_id && onGoToAlbum && (
              <button
                onClick={() => {
                  setMenuOpen(false);
                  onGoToAlbum({
                    id: track.album_id,
                    title: track.album,
                    artist: track.artist,
                    cover_path: track.album_cover_path || track.cover_path,
                  });
                }}
                className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs font-medium text-surface-200 hover:bg-white/[0.08] hover:text-white"
              >
                <Disc className="w-3.5 h-3.5 text-accent" />
                <span>Go to Album</span>
              </button>
            )}
            {track.artist && onGoToArtist && (
              <button
                onClick={() => {
                  setMenuOpen(false);
                  onGoToArtist({ id: track.artist_id, name: track.primary_artist || track.artist });
                }}
                className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs font-medium text-surface-200 hover:bg-white/[0.08] hover:text-white"
              >
                <User className="w-3.5 h-3.5 text-accent" />
                <span>Go to Artist</span>
              </button>
            )}
            {isAdmin && canEditTags && onEditTags && (
              <button
                onClick={() => {
                  setMenuOpen(false);
                  onEditTags(track);
                }}
                className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs font-medium text-surface-200 hover:bg-white/[0.08] hover:text-white"
              >
                <Edit3 className="w-3.5 h-3.5 text-accent" />
                <span>Edit Tags</span>
              </button>
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}

export function SearchView({
  initialQuery = '',
  onQueryChange,
  onAlbumClick,
  onArtistClick,
  user,
  onEditTags,
  onAddToPlaylist,
}) {
  const [query, setQuery] = useState(initialQuery);
  const [results, setResults] = useState(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [tab, setTab] = useState('all');
  const [showAllTracks, setShowAllTracks] = useState(false);
  const [recentSearches, setRecentSearches] = useState(() => loadRecentSearches());
  const [genres, setGenres] = useState([]);
  const [artistImages, setArtistImages] = useState(() => loadArtistImageCache());

  const inputRef = useRef(null);
  const requestIdRef = useRef(0);
  const abortRef = useRef(null);
  const actionAbortRef = useRef(null);
  const mountedRef = useRef(true);
  const { currentTrack, isPlaying, playTrack, togglePlay } = usePlayer();

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      actionAbortRef.current?.abort();
    };
  }, []);

  const updateQuery = useCallback(
    (next) => {
      setQuery(next);
      onQueryChange?.(next);
    },
    [onQueryChange],
  );

  const rememberEntity = useCallback((type, item) => {
    if (!item) return;
    setRecentSearches(saveRecentSearch({ type, item }));
  }, []);

  // Keep synced when navigated externally (e.g. clicking a genre on HomeView or Back/Forward)
  useEffect(() => {
    setQuery(initialQuery || '');
  }, [initialQuery]);

  // Press '/' anywhere on SearchView to focus the search bar
  useEffect(() => {
    const handler = (event) => {
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;
      if (
        ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(target?.tagName) ||
        target?.isContentEditable ||
        hasOpenDialog() ||
        document.querySelector('[role="dialog"], [role="alertdialog"]')
      ) {
        return;
      }
      event.preventDefault();
      inputRef.current?.focus();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  // Load genres for empty state exploration
  useEffect(() => {
    const controller = new AbortController();
    api
      .genres({ signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted && Array.isArray(data)) {
          setGenres(data.slice(0, 16));
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  // Debounced search fetch with AbortController + stale response guard
  useEffect(() => {
    const reqId = ++requestIdRef.current;
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }

    setError(false);
    setShowAllTracks(false);

    const q = query.trim();
    if (!q) {
      setResults(null);
      setSearching(false);
      return;
    }

    setSearching(true);
    const timer = setTimeout(() => {
      const controller = new AbortController();
      abortRef.current = controller;

      api
        .search(q, { signal: controller.signal })
        .then((data) => {
          if (reqId !== requestIdRef.current || controller.signal.aborted) return;
          setResults({
            tracks: Array.isArray(data?.tracks) ? data.tracks : [],
            albums: Array.isArray(data?.albums) ? data.albums : [],
            artists: Array.isArray(data?.artists) ? data.artists : [],
          });
        })
        .catch((err) => {
          if (
            err?.name === 'AbortError' ||
            reqId !== requestIdRef.current ||
            controller.signal.aborted
          ) {
            return;
          }
          setResults(null);
          setError(true);
        })
        .finally(() => {
          if (reqId === requestIdRef.current && !controller.signal.aborted) {
            setSearching(false);
          }
        });
    }, 280);

    return () => {
      clearTimeout(timer);
      if (abortRef.current) {
        abortRef.current.abort();
        abortRef.current = null;
      }
    };
  }, [query, retry]);

  // Gently enrich cached artist portraits for visible search artists & recent artists
  useEffect(() => {
    const fromSearch = results?.artists?.slice(0, ALL_ARTISTS_PREVIEW_LIMIT) || [];
    const fromRecents = recentSearches
      .filter((r) => r.type === 'artist' && r.title)
      .map((r) => ({ id: r.id, name: r.title }));
    const visibleArtists = [...fromSearch, ...fromRecents];
    if (visibleArtists.length === 0) return;

    const cache = loadArtistImageCache();
    const seen = new Set();
    const missing = visibleArtists.filter((a) => {
      if (!a?.name || seen.has(a.name) || Object.hasOwn(cache, a.name)) return false;
      seen.add(a.name);
      return true;
    });
    if (missing.length === 0) return;

    const controller = new AbortController();
    (async () => {
      let changed = false;
      await Promise.allSettled(
        missing.map(async (artist) => {
          if (controller.signal.aborted) return;
          try {
            const data = await api.spotifyArtist(artist.name, { signal: controller.signal });
            if (controller.signal.aborted) return;
            if (data?.found && data.artist?.image) {
              cache[artist.name] = data.artist.image;
              changed = true;
            } else if (data?.found === false) {
              cache[artist.name] = 'none';
              changed = true;
            }
          } catch {
            // Avoid caching 'none' on transient network/server errors.
          }
        }),
      );
      if (!controller.signal.aborted && changed) {
        saveArtistImageCache(cache);
        setArtistImages({ ...cache });
      }
    })();

    return () => controller.abort();
  }, [results, recentSearches]);

  const handlePlayAlbum = useCallback(
    async (album) => {
      rememberEntity('album', album);
      actionAbortRef.current?.abort();
      const controller = new AbortController();
      actionAbortRef.current = controller;
      try {
        const res = await api.album(album.id, { signal: controller.signal });
        if (!mountedRef.current || controller.signal.aborted) return;
        const rawTracks = res?.tracks || (Array.isArray(res) ? res : []);
        const tracks = rawTracks.filter((t) => t.available !== false);
        if (tracks.length > 0) playTrack(tracks[0], tracks);
      } catch (err) {
        if (err?.name === 'AbortError' || controller.signal.aborted || !mountedRef.current) return;
        toast(`Failed to play album: ${err?.message || 'Try again'}`, 'error');
      }
    },
    [playTrack, rememberEntity],
  );

  const handlePlayArtist = useCallback(
    async (artist) => {
      rememberEntity('artist', artist);
      actionAbortRef.current?.abort();
      const controller = new AbortController();
      actionAbortRef.current = controller;
      try {
        const res = artist.id
          ? await api.artist(artist.id, { signal: controller.signal })
          : await api.artistByName(artist.name, { signal: controller.signal });
        if (!mountedRef.current || controller.signal.aborted) return;
        const rawTracks = res?.tracks || [];
        const tracks = rawTracks.filter((t) => t.available !== false);
        if (tracks.length > 0) playTrack(tracks[0], tracks);
      } catch (err) {
        if (err?.name === 'AbortError' || controller.signal.aborted || !mountedRef.current) return;
        toast(`Failed to play artist: ${err?.message || 'Try again'}`, 'error');
      }
    },
    [playTrack, rememberEntity],
  );

  const handleOpenAlbum = useCallback(
    (album) => {
      rememberEntity('album', album);
      onAlbumClick?.(album);
    },
    [onAlbumClick, rememberEntity],
  );

  const handleOpenArtist = useCallback(
    (artist) => {
      rememberEntity('artist', artist);
      onArtistClick?.(artist);
    },
    [onArtistClick, rememberEntity],
  );

  const handlePlaySearchTrack = useCallback(
    (track) => {
      rememberEntity('track', track);
      const playable = (results?.tracks || []).filter((t) => t.available !== false);
      playTrack(track, playable.length > 0 ? playable : [track]);
    },
    [playTrack, rememberEntity, results],
  );

  const handleActivateRecent = useCallback(
    (entry) => {
      setRecentSearches(saveRecentSearch(entry));
      if (entry.type === 'artist') {
        onArtistClick?.({ id: entry.id, name: entry.title });
        return;
      }
      if (entry.type === 'album') {
        onAlbumClick?.({
          id: entry.id,
          title: entry.title,
          artist: entry.subtitle,
          cover_path: entry.cover_path,
        });
        return;
      }
      if (currentTrack?.id === entry.id) {
        togglePlay();
        return;
      }
      const trackObj = {
        id: entry.id,
        title: entry.title,
        artist: entry.subtitle,
        cover_path: entry.cover_path,
        album_id: entry.album_id,
        artist_id: entry.artist_id,
        duration: entry.duration,
        format: entry.format,
        available: true,
      };
      playTrack(trackObj, [trackObj]);
    },
    [currentTrack?.id, onAlbumClick, onArtistClick, playTrack, togglePlay],
  );

  const topResult = useMemo(() => pickTopResult(results, query), [results, query]);

  const totalCount = results
    ? results.tracks.length + results.albums.length + results.artists.length
    : 0;

  const trimmedQuery = query.trim();
  const hasResultsForTab = results
    ? tab === 'all'
      ? totalCount > 0
      : (results[tab]?.length || 0) > 0
    : false;

  const showArtistsShelfOnAll =
    Boolean(results?.artists?.length) &&
    !(topResult?.type === 'artist' && results.artists.length === 1);

  const showAlbumsShelfOnAll =
    Boolean(results?.albums?.length) &&
    !(topResult?.type === 'album' && results.albums.length === 1);

  const visibleTracksOnTab = results
    ? showAllTracks
      ? results.tracks
      : results.tracks.slice(0, TRACKS_TAB_INITIAL_LIMIT)
    : [];

  const renderTopResultCard = () => {
    if (!topResult) return null;
    const { type, item } = topResult;

    const isArtist = type === 'artist';
    const isAlbum = type === 'album';
    const isTrack = type === 'track';

    const title = isArtist ? item.name : isAlbum ? item.title : item.title || item.file_name;
    const artistPortrait = isArtist ? getCachedArtistImage(item.name, artistImages) : null;
    const coverSrc = isArtist
      ? artistPortrait
      : item.cover_path
      ? api.coverUrl(item.cover_path)
      : null;

    const isCurrentTrackItem = isTrack && currentTrack?.id === item.id;
    const isCurrentAlbumItem =
      isAlbum &&
      currentTrack &&
      (currentTrack.album_id != null && item.id != null
        ? String(currentTrack.album_id) === String(item.id)
        : item.title && currentTrack.album === item.title);
    const showPause = (isCurrentTrackItem || isCurrentAlbumItem) && isPlaying;

    const subtitleParts = [];
    if (isArtist) {
      if (item.album_count) {
        subtitleParts.push(`${item.album_count} ${item.album_count === 1 ? 'album' : 'albums'}`);
      }
      if (item.track_count) {
        subtitleParts.push(`${item.track_count} ${item.track_count === 1 ? 'track' : 'tracks'}`);
      }
    } else if (isAlbum) {
      if (item.artist) subtitleParts.push(item.artist);
      if (item.year) subtitleParts.push(String(item.year));
    } else {
      if (item.artist) subtitleParts.push(item.artist);
      if (item.duration) subtitleParts.push(formatDuration(item.duration));
    }

    const handleCardClick = () => {
      if (isArtist) handleOpenArtist(item);
      else if (isAlbum) handleOpenAlbum(item);
      else if (isCurrentTrackItem) togglePlay();
      else handlePlaySearchTrack(item);
    };

    const handlePlayBtn = (e) => {
      e.stopPropagation();
      if (isTrack) {
        if (isCurrentTrackItem) togglePlay();
        else handlePlaySearchTrack(item);
      } else if (isAlbum) {
        if (isCurrentAlbumItem) togglePlay();
        else handlePlayAlbum(item);
      } else {
        handlePlayArtist(item);
      }
    };

    return (
      <section className="min-w-0 flex flex-col">
        <div className="section-heading">
          <h2>Top result</h2>
        </div>
        <div
          role="button"
          tabIndex={0}
          onClick={handleCardClick}
          onKeyDown={(e) => {
            if (e.target !== e.currentTarget) return;
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              e.stopPropagation();
              handleCardClick();
            }
          }}
          className="search-top-card group flex-1"
        >
          <div className={`search-top-art ${isArtist ? 'is-artist' : ''}`}>
            {coverSrc ? (
              <img src={coverSrc} alt={title} draggable="false" />
            ) : (
              <div className="w-full h-full flex items-center justify-center bg-white/[0.03]">
                {isArtist ? (
                  <Users className="w-9 h-9 text-surface-500 stroke-1" />
                ) : isAlbum ? (
                  <Disc className="w-9 h-9 text-surface-500 stroke-1" />
                ) : (
                  <Music2 className="w-9 h-9 text-surface-500 stroke-1" />
                )}
              </div>
            )}
          </div>

          <div className="min-w-0 mt-5 pr-12">
            <h3 className="text-xl sm:text-2xl font-semibold tracking-tight text-white line-clamp-2 group-hover:text-accent transition-colors">
              {title}
            </h3>
            <div className="flex flex-wrap items-center gap-2 mt-2 text-xs text-surface-400">
              <span className="search-type-pill">
                {isArtist ? 'Artist' : isAlbum ? 'Album' : 'Track'}
              </span>
              {subtitleParts.length > 0 && (
                <span className="truncate">{subtitleParts.join(' · ')}</span>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={handlePlayBtn}
            aria-label={`${showPause ? 'Pause' : 'Play'} ${title}`}
            className={`search-top-play ${showPause ? 'is-visible' : ''}`}
            title={showPause ? 'Pause' : 'Play'}
          >
            {showPause ? (
              <Pause className="w-5 h-5 fill-surface-950 text-surface-950" />
            ) : (
              <Play className="w-5 h-5 fill-surface-950 text-surface-950 ml-0.5" />
            )}
          </button>
        </div>
      </section>
    );
  };

  const tabs = [
    { id: 'all', label: 'All', count: results ? totalCount : null },
    { id: 'tracks', label: 'Tracks', count: results ? results.tracks.length : null },
    { id: 'albums', label: 'Albums', count: results ? results.albums.length : null },
    { id: 'artists', label: 'Artists', count: results ? results.artists.length : null },
  ];

  return (
    <div className="search-view animate-fade-in">
      {/* Top Search Bar + Category Filter Bar */}
      <div className="search-header">
        <div className="search-bar-wrap">
          {searching ? (
            <Loader2 className="w-4 h-4 text-accent animate-spin search-bar-icon" />
          ) : (
            <Search className="w-4 h-4 search-bar-icon" />
          )}
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => updateQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && query) {
                updateQuery('');
              }
            }}
            aria-label="Search library"
            placeholder="Search tracks, albums, artists, genres..."
            className="search-hero-input"
            autoFocus
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                updateQuery('');
                inputRef.current?.focus();
              }}
              aria-label="Clear search"
              title="Clear search"
              className="search-bar-clear"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="search-toolbar">
          <div className="search-tabs" role="tablist" aria-label="Search categories">
            {tabs.map((item) => {
              const active = tab === item.id;
              const empty = item.count === 0 && item.id !== 'all';
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setTab(item.id)}
                  className={`search-tab ${active ? 'is-active' : ''} ${empty ? 'is-empty' : ''}`}
                >
                  <span>{item.label}</span>
                  {item.count !== null && item.id !== 'all' && (
                    <span className="search-tab-count">{item.count}</span>
                  )}
                </button>
              );
            })}
          </div>

          <div className="search-status" role="status" aria-live="polite">
            {searching ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin text-accent" />
                <span>Searching library</span>
              </>
            ) : error ? (
              <>
                <WifiOff className="w-3.5 h-3.5 text-surface-400" />
                <span>Search unavailable</span>
                <button
                  type="button"
                  onClick={() => setRetry((v) => v + 1)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.1] text-surface-200 transition-colors"
                  aria-label="Retry search"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>Retry</span>
                </button>
              </>
            ) : null}
          </div>
        </div>
      </div>

      {/* Empty Query State: Spotify-style Recents + Explore Genres */}
      {!trimmedQuery && (
        <div className="search-empty-hub">
          {recentSearches.length > 0 && (
            <section className="search-recents-section">
              <div className="section-heading">
                <h2>Recents</h2>
                <button
                  type="button"
                  onClick={() => setRecentSearches(clearRecentSearches())}
                >
                  Clear recent searches
                </button>
              </div>
              <div className="search-recents-rows">
                {recentSearches.map((entry) => {
                  const isArtist = entry.type === 'artist';
                  const isAlbum = entry.type === 'album';
                  const isTrack = entry.type === 'track';
                  const coverSrc = isArtist
                    ? getCachedArtistImage(entry.title, artistImages)
                    : entry.cover_path
                      ? api.coverUrl(entry.cover_path)
                      : null;
                  const isActive =
                    (isTrack && currentTrack?.id === entry.id) ||
                    (isAlbum &&
                      currentTrack?.album_id != null &&
                      String(currentTrack.album_id) === String(entry.id));
                  const typeLabel = isArtist ? 'Artist' : isAlbum ? 'Album' : 'Song';
                  const subtitle =
                    !isArtist && entry.subtitle ? `${typeLabel} · ${entry.subtitle}` : typeLabel;

                  return (
                    <div
                      key={entry.key}
                      role="button"
                      tabIndex={0}
                      onClick={() => handleActivateRecent(entry)}
                      onKeyDown={(e) => {
                        if (e.target !== e.currentTarget) return;
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          handleActivateRecent(entry);
                        }
                      }}
                      className={`search-recent-row group ${isActive ? 'is-active' : ''}`}
                    >
                      <div className={`search-recent-art ${isArtist ? 'is-artist' : ''}`}>
                        {coverSrc ? (
                          <img src={coverSrc} alt="" loading="lazy" draggable="false" />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center bg-white/[0.03]">
                            {isArtist ? (
                              <Users className="w-5 h-5 text-surface-500" />
                            ) : isAlbum ? (
                              <Disc className="w-5 h-5 text-surface-500" />
                            ) : (
                              <Music2 className="w-5 h-5 text-surface-500" />
                            )}
                          </div>
                        )}
                        {isTrack && (
                          <span className={`search-song-play ${isActive && isPlaying ? 'is-visible' : ''}`}>
                            {isActive && isPlaying ? (
                              <Pause className="w-4 h-4 fill-white text-white" />
                            ) : (
                              <Play className="w-4 h-4 fill-white text-white ml-0.5" />
                            )}
                          </span>
                        )}
                      </div>

                      <div className="min-w-0 flex-1">
                        <p
                          className={`text-sm font-medium truncate transition-colors ${
                            isActive ? 'text-accent font-semibold' : 'text-surface-100 group-hover:text-white'
                          }`}
                        >
                          {entry.title}
                        </p>
                        <p className="text-xs text-surface-400 truncate mt-0.5">{subtitle}</p>
                      </div>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setRecentSearches(removeRecentSearch(entry.key));
                        }}
                        aria-label={`Remove ${entry.title} from recent searches`}
                        title="Remove from recent searches"
                        className="search-recent-row-remove"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {genres.length > 0 && (
            <section>
              <div className="section-heading">
                <h2>Browse genres</h2>
              </div>
              <div className="genre-list">
                {genres.map((g) => (
                  <GenrePill
                    key={g.name}
                    genre={g.name}
                    count={g.track_count}
                    onClick={() => updateQuery(g.name)}
                  />
                ))}
              </div>
            </section>
          )}

          {recentSearches.length === 0 && genres.length === 0 && (
            <p className="text-sm text-surface-500">
              Find a song, album, artist, or genre in your library.
            </p>
          )}
        </div>
      )}

      {/* Results Area */}
      {results && !searching && !error && trimmedQuery && (
        <div className="search-results">
          {/* ALL TAB */}
          {tab === 'all' && hasResultsForTab && (
            <>
              {/* Hero Split: Top Result + Top 5 Songs */}
              {(topResult || results.tracks.length > 0) && (
                <div
                  className={
                    topResult && results.tracks.length > 0
                      ? 'search-hero-grid'
                      : 'search-hero-single'
                  }
                >
                  {renderTopResultCard()}

                  {results.tracks.length > 0 && (
                    <section className="min-w-0 flex flex-col">
                      <div className="section-heading">
                        <h2>Songs</h2>
                        {results.tracks.length > ALL_SONGS_PREVIEW_LIMIT && (
                          <button type="button" onClick={() => setTab('tracks')}>
                            <span>See all ({results.tracks.length})</span>
                            <ArrowRight className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                      <div className="search-songs-list flex-1">
                        {results.tracks.slice(0, ALL_SONGS_PREVIEW_LIMIT).map((track) => (
                          <SearchSongRow
                            key={track.id}
                            track={track}
                            onPlay={handlePlaySearchTrack}
                            user={user}
                            onEditTags={onEditTags}
                            onGoToAlbum={handleOpenAlbum}
                            onGoToArtist={handleOpenArtist}
                            onAddToPlaylist={onAddToPlaylist}
                          />
                        ))}
                      </div>
                    </section>
                  )}
                </div>
              )}

              {/* Artists Shelf (capped to 1 clean row) */}
              {showArtistsShelfOnAll && (
                <section>
                  <div className="section-heading">
                    <h2>Artists</h2>
                    {results.artists.length > ALL_ARTISTS_PREVIEW_LIMIT && (
                      <button type="button" onClick={() => setTab('artists')}>
                        <span>See all ({results.artists.length})</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4">
                    {results.artists.slice(0, ALL_ARTISTS_PREVIEW_LIMIT).map((artist) => (
                      <ArtistCard
                        key={artist.id}
                        artist={artist}
                        image={getCachedArtistImage(artist.name, artistImages)}
                        onClick={handleOpenArtist}
                      />
                    ))}
                  </div>
                </section>
              )}

              {/* Albums Shelf (capped to 1 clean row) */}
              {showAlbumsShelfOnAll && (
                <section>
                  <div className="section-heading">
                    <h2>Albums</h2>
                    {results.albums.length > ALL_ALBUMS_PREVIEW_LIMIT && (
                      <button type="button" onClick={() => setTab('albums')}>
                        <span>See all ({results.albums.length})</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                  <div className="album-shelf">
                    {results.albums.slice(0, ALL_ALBUMS_PREVIEW_LIMIT).map((album) => (
                      <AlbumCard
                        key={album.id}
                        album={album}
                        onClick={handleOpenAlbum}
                        onArtistClick={handleOpenArtist}
                        onPlay={handlePlayAlbum}
                      />
                    ))}
                  </div>
                </section>
              )}
            </>
          )}

          {/* DEDICATED TRACKS TAB */}
          {tab === 'tracks' && results.tracks.length > 0 && (
            <section className="space-y-4">
              <div className="section-heading">
                <div>
                  <h2>Tracks</h2>
                  <p>{results.tracks.length} matching {results.tracks.length === 1 ? 'track' : 'tracks'}</p>
                </div>
                <button
                  type="button"
                  onClick={() => handlePlaySearchTrack(results.tracks[0])}
                  className="btn-glass text-xs py-1.5 px-3.5 rounded-xl inline-flex items-center gap-1.5"
                >
                  <Play className="w-3.5 h-3.5 fill-current text-accent" />
                  <span>Play all</span>
                </button>
              </div>

              <div className="glass-panel rounded-2xl overflow-hidden border border-white/[0.06]">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-white/[0.06] text-surface-500 text-[11px] font-semibold uppercase tracking-wider">
                      <th className="px-3 sm:px-4 py-3 text-center w-12">#</th>
                      <th className="w-8 px-1 py-3 text-center"></th>
                      <th className="px-3 sm:px-4 py-3">Title</th>
                      <th className="px-3 sm:px-4 py-3 hidden sm:table-cell">Artist</th>
                      <th className="px-3 sm:px-4 py-3 hidden md:table-cell">Album</th>
                      <th className="px-3 sm:px-4 py-3 text-right hidden sm:table-cell">Duration</th>
                      <th className="px-2 py-3 text-center hidden lg:table-cell">Format</th>
                      <th className="w-9 px-2 py-3"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.03]">
                    {visibleTracksOnTab.map((track, idx) => (
                      <TrackRow
                        key={track.id}
                        track={track}
                        index={idx}
                        displayIndex={idx + 1}
                        onPlay={handlePlaySearchTrack}
                        isPlaying={currentTrack?.id === track.id}
                        user={user}
                        onEditTags={onEditTags}
                        onGoToAlbum={handleOpenAlbum}
                        onGoToArtist={handleOpenArtist}
                        onAddToPlaylist={onAddToPlaylist}
                      />
                    ))}
                  </tbody>
                </table>

                {!showAllTracks && results.tracks.length > TRACKS_TAB_INITIAL_LIMIT && (
                  <div className="p-3 border-t border-white/[0.06] flex justify-center">
                    <button
                      type="button"
                      onClick={() => setShowAllTracks(true)}
                      className="text-xs font-medium text-surface-300 hover:text-white px-4 py-2 rounded-xl hover:bg-white/[0.05] transition-colors"
                    >
                      Show all {results.tracks.length} tracks
                    </button>
                  </div>
                )}
              </div>
            </section>
          )}

          {/* DEDICATED ALBUMS TAB */}
          {tab === 'albums' && results.albums.length > 0 && (
            <section>
              <div className="section-heading">
                <h2>Albums ({results.albums.length})</h2>
              </div>
              <div className="album-grid">
                {results.albums.map((album) => (
                  <AlbumCard
                    key={album.id}
                    album={album}
                    onClick={handleOpenAlbum}
                    onArtistClick={handleOpenArtist}
                    onPlay={handlePlayAlbum}
                  />
                ))}
              </div>
            </section>
          )}

          {/* DEDICATED ARTISTS TAB */}
          {tab === 'artists' && results.artists.length > 0 && (
            <section>
              <div className="section-heading">
                <h2>Artists ({results.artists.length})</h2>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4">
                {results.artists.map((artist) => (
                  <ArtistCard
                    key={artist.id}
                    artist={artist}
                    image={getCachedArtistImage(artist.name, artistImages)}
                    onClick={handleOpenArtist}
                  />
                ))}
              </div>
            </section>
          )}

          {/* EMPTY RESULTS FOR ACTIVE TAB */}
          {!hasResultsForTab && (
            <div className="search-no-results">
              <p className="text-sm text-surface-300 font-medium">
                No matching results found for &ldquo;{trimmedQuery}&rdquo;
              </p>
              {tab !== 'all' && totalCount > 0 && (
                <button
                  type="button"
                  onClick={() => setTab('all')}
                  className="mt-3 text-xs font-medium text-accent hover:underline"
                >
                  View {totalCount} {totalCount === 1 ? 'result' : 'results'} in All
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

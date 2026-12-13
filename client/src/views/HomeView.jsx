import { shuffled as shuffleTracks } from '../utils/playback.js';
import { useState, useEffect, useId, useMemo, useCallback, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import {
  Disc,
  Play,
  Shuffle,
  Heart,
  ArrowRight,
  Loader2,
  Dices,
  RotateCw,
  ListStart,
  ListPlus,
  FolderPlus,
  User,
} from "lucide-react";
import { api } from "../api.js";
import { cssUrl } from "../utils/css.js";
import { AlbumCard } from "../components/cards/AlbumCard.jsx";
import {
  CLOSE_ALBUM_MENUS_EVENT,
  clampMenuPosition,
  useAlbumActions,
  useAlbumContextMenu,
} from "../components/cards/AlbumContextMenu.jsx";
import { GenrePill } from "../components/cards/GenrePill.jsx";
import { usePlayer } from "../context/PlayerContext.jsx";
import { useFavorites } from "../context/FavoritesContext.jsx";
import { toast } from "../components/layout/Toast.jsx";

function formatDuration(sec) {
  if (!sec || sec <= 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function getSeededIndex(length, salt = "") {
  if (length <= 0) return 0;
  const d = new Date();
  const str = `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}-${salt}`;
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = (hash << 5) - hash + str.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash) % length;
}

function useTileContextMenu() {
  const menuId = useId();
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState({ left: 8, top: 8 });
  const menuRef = useRef(null);
  const anchorRef = useRef({ x: 8, y: 8 });

  const close = useCallback(() => setOpen(false), []);
  const openAt = useCallback((e) => {
    e.preventDefault();
    e.stopPropagation();
    const x = typeof e.clientX === "number" ? e.clientX : 8;
    const y = typeof e.clientY === "number" ? e.clientY : 8;
    anchorRef.current = { x, y };
    setPos(clampMenuPosition(x, y, 224, 280));
    if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
      try { window.dispatchEvent(new CustomEvent(CLOSE_ALBUM_MENUS_EVENT, { detail: menuId })); } catch {}
    }
    setOpen(true);
  }, [menuId]);

  useLayoutEffect(() => {
    if (!open || !menuRef.current || typeof menuRef.current.getBoundingClientRect !== "function") return;
    const rect = menuRef.current.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      const next = clampMenuPosition(anchorRef.current.x, anchorRef.current.y, rect.width, rect.height);
      setPos((prev) => (prev.left === next.left && prev.top === next.top ? prev : next));
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e) => { if (menuRef.current && !menuRef.current.contains(e.target)) setOpen(false); };
    const onKeyDown = (e) => { if (e.key === "Escape") { e.preventDefault(); setOpen(false); } };
    const onScroll = (e) => { if (menuRef.current && menuRef.current.contains(e.target)) return; setOpen(false); };
    const onOther = (e) => { if (e.detail !== menuId) setOpen(false); };
    menuRef.current?.querySelector?.("button:not(:disabled)")?.focus?.({ preventScroll: true });
    document.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener(CLOSE_ALBUM_MENUS_EVENT, onOther);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener(CLOSE_ALBUM_MENUS_EVENT, onOther);
    };
  }, [open, menuId]);

  const onMenuKeyDown = (event) => {
    event.stopPropagation();
    if (event.key === "Escape") { event.preventDefault(); setOpen(false); return; }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const items = Array.from(menuRef.current?.querySelectorAll("button:not(:disabled)") || []);
    if (!items.length) return;
    event.preventDefault();
    const index = items.indexOf(document.activeElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
      : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items[next].focus();
  };

  return { open, pos, menuRef, openAt, close, onMenuKeyDown };
}

function LikedSongsTile({ onOpen, onPlay }) {
  const { open, pos, menuRef, openAt, close, onMenuKeyDown } = useTileContextMenu();
  const { playTrack, addManyToQueue, playManyNext } = usePlayer();
  const [busy, setBusy] = useState(false);
  const actionAbortRef = useRef(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      actionAbortRef.current?.abort();
    };
  }, []);

  const loadLikedTracks = async (signal) => {
    const data = await api.favorites({ type: "tracks", all: true }, { signal });
    const rawTracks = data?.tracks || (Array.isArray(data) ? data : []);
    const tracks = rawTracks.filter((t) => t && t.available !== false);
    if (!tracks.length) {
      toast("No liked tracks yet — click heart to like tracks", "info");
      return null;
    }
    return tracks;
  };

  const runLiked = async (fn, errLabel) => {
    if (busy) return;
    close();
    actionAbortRef.current?.abort();
    const controller = new AbortController();
    actionAbortRef.current = controller;
    setBusy(true);
    try {
      await fn(controller.signal);
    } catch (err) {
      if (err?.name === "AbortError" || controller.signal.aborted || !mountedRef.current) return;
      toast(`${errLabel}: ${err?.message || "Try again"}`, "error");
    } finally {
      if (mountedRef.current && actionAbortRef.current === controller) setBusy(false);
    }
  };

  const portalTarget = typeof document !== "undefined" ? document.fullscreenElement || document.body : null;

  return (
    <div className="repeat-item" onContextMenu={openAt}>
      <button className="repeat-open" onClick={onOpen}>
        <span className="liked-art"><Heart size={20} strokeWidth={1.5} /></span>
        <span>Liked songs</span>
      </button>
      <button
        className="repeat-play"
        aria-label="Play liked songs"
        onClick={(e) => { e.stopPropagation(); onPlay(); }}
      >
        <Play size={14} fill="currentColor" />
      </button>
      {open && portalTarget && createPortal(
        <div
          ref={menuRef}
          role="menu"
          aria-label="Actions for Liked songs"
          onKeyDown={onMenuKeyDown}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}
          className="track-context-menu album-context-menu fixed glass-panel rounded-2xl py-1.5 min-w-[220px] z-[200] shadow-glass border border-white/[0.1] animate-fade-in"
          style={{ top: pos.top, left: pos.left }}
        >
          <div className="track-context-heading album-context-heading">
            <span className="album-context-title">Liked songs</span>
            <span className="album-context-artist">Favorites</span>
          </div>
          <button type="button" role="menuitem" disabled={busy} className="track-context-action" onClick={(e) => { e.stopPropagation(); close(); onPlay(); }}>
            <Play size={15} /><span>Play Liked Songs</span>
          </button>
          <button type="button" role="menuitem" disabled={busy} className="track-context-action" onClick={(e) => {
            e.stopPropagation();
            runLiked(async (signal) => {
              const tracks = await loadLikedTracks(signal);
              if (!tracks || signal.aborted || !mountedRef.current) return;
              const mixed = shuffleTracks(tracks);
              playTrack(mixed[0], mixed);
            }, "Failed to shuffle liked songs");
          }}>
            <Shuffle size={15} /><span>Shuffle Play</span>
          </button>
          <button type="button" role="menuitem" disabled={busy} className="track-context-action" onClick={(e) => {
            e.stopPropagation();
            runLiked(async (signal) => {
              const tracks = await loadLikedTracks(signal);
              if (!tracks || signal.aborted || !mountedRef.current) return;
              playManyNext(tracks);
              toast("Playing Liked Songs next", "success");
            }, "Failed to queue liked songs");
          }}>
            <ListStart size={15} /><span>Play Next</span>
          </button>
          <button type="button" role="menuitem" disabled={busy} className="track-context-action" onClick={(e) => {
            e.stopPropagation();
            runLiked(async (signal) => {
              const tracks = await loadLikedTracks(signal);
              if (!tracks || signal.aborted || !mountedRef.current) return;
              addManyToQueue(tracks);
              toast("Added Liked Songs to queue", "success");
            }, "Failed to queue liked songs");
          }}>
            <ListPlus size={15} /><span>Add to Queue</span>
          </button>
          <div className="h-px bg-white/[0.06] my-1" />
          <button type="button" role="menuitem" className="track-context-action" onClick={(e) => { e.stopPropagation(); close(); onOpen(); }}>
            <Heart size={15} /><span>Open Favorites</span>
          </button>
        </div>,
        portalTarget
      )}
    </div>
  );
}

function RepeatTile({ item, onOpen, onPlay, onAlbumClick, onArtistClick, onPlayAlbum }) {
  const album = item.type === "album" ? item.data : null;
  const track = item.type === "track" ? item.data : null;
  const { onContextMenu: albumContextMenu, menuElement: albumMenuElement } = useAlbumContextMenu({
    album,
    onOpen: onAlbumClick,
    onPlay: onPlayAlbum,
    onArtistClick,
  });
  const trackMenu = useTileContextMenu();
  const actions = useAlbumActions();
  const { addToQueue, playNext } = usePlayer();
  const { isTrackStarred, toggleFavoriteTrack } = useFavorites();
  const trackStarred = track?.id != null ? isTrackStarred(track.id) : false;
  const portalTarget = typeof document !== "undefined" ? document.fullscreenElement || document.body : null;

  return (
    <div
      className="repeat-item"
      onContextMenu={album ? albumContextMenu : track ? trackMenu.openAt : undefined}
    >
      <button
        className="repeat-open"
        onClick={() => onOpen(item)}
      >
        <span className="repeat-art">
          {item.cover_path ? (
            <img src={api.coverUrl(item.cover_path)} alt="" />
          ) : (
            <Disc size={20} />
          )}
        </span>
        <span title={item.title}>{item.title}</span>
      </button>
      <button
        className="repeat-play"
        aria-label={`Play ${item.title}`}
        onClick={(e) => {
          e.stopPropagation();
          onPlay(item);
        }}
      >
        <Play size={14} fill="currentColor" />
      </button>
      {albumMenuElement}
      {track && trackMenu.open && portalTarget && createPortal(
        <div
          ref={trackMenu.menuRef}
          role="menu"
          aria-label={`Actions for ${item.title}`}
          onKeyDown={trackMenu.onMenuKeyDown}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}
          className="track-context-menu album-context-menu fixed glass-panel rounded-2xl py-1.5 min-w-[220px] z-[200] shadow-glass border border-white/[0.1] animate-fade-in"
          style={{ top: trackMenu.pos.top, left: trackMenu.pos.left }}
        >
          <div className="track-context-heading album-context-heading">
            <span className="album-context-title">{item.title}</span>
            {track.artist && <span className="album-context-artist">{track.artist}</span>}
          </div>
          <button type="button" role="menuitem" className="track-context-action" onClick={(e) => { e.stopPropagation(); trackMenu.close(); onPlay(item); }}>
            <Play size={15} /><span>Play</span>
          </button>
          <button type="button" role="menuitem" className="track-context-action" onClick={(e) => { e.stopPropagation(); trackMenu.close(); playNext(track); }}>
            <ListStart size={15} /><span>Play Next</span>
          </button>
          <button type="button" role="menuitem" className="track-context-action" onClick={(e) => { e.stopPropagation(); trackMenu.close(); addToQueue(track); }}>
            <ListPlus size={15} /><span>Add to Queue</span>
          </button>
          <div className="h-px bg-white/[0.06] my-1" />
          {actions?.onAddToPlaylist && (
            <button type="button" role="menuitem" className="track-context-action" onClick={(e) => { e.stopPropagation(); trackMenu.close(); actions.onAddToPlaylist(track); }}>
              <FolderPlus size={15} /><span>Add to Playlist</span>
            </button>
          )}
          {track.id != null && (
            <button type="button" role="menuitem" className="track-context-action" onClick={(e) => { e.stopPropagation(); trackMenu.close(); toggleFavoriteTrack(track.id); }}>
              <Heart size={15} className={trackStarred ? "fill-current" : ""} /><span>{trackStarred ? "Remove from Favorites" : "Like Track"}</span>
            </button>
          )}
          {(track.album_id != null || track.artist) && <div className="h-px bg-white/[0.06] my-1" />}
          {track.album_id != null && (
            <button type="button" role="menuitem" className="track-context-action" onClick={(e) => { e.stopPropagation(); trackMenu.close(); onAlbumClick?.({ id: track.album_id, title: track.album, cover_path: track.album_cover_path || track.cover_path }); }}>
              <Disc size={15} /><span>Go to Album</span>
            </button>
          )}
          {track.artist && (
            <button type="button" role="menuitem" className="track-context-action" onClick={(e) => { e.stopPropagation(); trackMenu.close(); onArtistClick?.({ id: track.artist_id, name: track.primary_artist || track.artist }); }}>
              <User size={15} /><span>Go to Artist</span>
            </button>
          )}
        </div>,
        portalTarget
      )}
    </div>
  );
}

function AlbumShelf({ albums, minimum = 6, onAlbumClick, onArtistClick, onPlay }) {
  const ref = useRef(null);
  const [columns, setColumns] = useState(6);
  useLayoutEffect(() => {
    const shelf = ref.current;
    const measure = () => {
      const tracks = getComputedStyle(shelf).gridTemplateColumns.split(/\s+/);
      setColumns(Math.max(1, tracks.filter(track => parseFloat(track) > 0).length));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(shelf);
    return () => observer.disconnect();
  }, []);
  // Home shelves show complete rows; the full collection remains in the library.
  const target = Math.ceil(minimum / columns) * columns;
  const available = Math.min(albums.length, target);
  const count = available >= columns ? Math.floor(available / columns) * columns : available;
  return (
    <div ref={ref} className="album-shelf">
      {albums.slice(0, count).map(album => (
        <AlbumCard key={album.id} album={album} onClick={onAlbumClick} onArtistClick={onArtistClick} onPlay={onPlay} />
      ))}
    </div>
  );
}

export function HomeView({ onAlbumClick, onArtistClick, onNavigate }) {
  const [recentAlbums, setRecentAlbums] = useState([]);
  const [addedAlbums, setAddedAlbums] = useState([]);
  const [popularAlbums, setPopularAlbums] = useState([]);
  const [unplayedAlbums, setUnplayedAlbums] = useState([]);
  const [genres, setGenres] = useState([]);
  const [topTracks, setTopTracks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [spotlightOffset, setSpotlightOffset] = useState(0);
  const [rediscoverOffset, setRediscoverOffset] = useState(0);

  const { playTrack } = usePlayer();
  const actionAbortRef = useRef(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      actionAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const opts = { signal: controller.signal };
    const extractAlbums = (res) => (Array.isArray(res) ? res : res?.albums || []);
    setLoading(true);
    Promise.all([
      api.albums({ sort: "recent", limit: 24 }, opts).catch(() => []),
      api.albums({ sort: "created_at", order: "desc", limit: 24 }, opts).catch(() => []),
      api.albums({ sort: "play_count", order: "desc", limit: 24 }, opts).catch(() => []),
      api.albums({ sort: "play_count", order: "asc", limit: 36 }, opts).catch(() => []),
      api.genres(opts).catch(() => []),
      api
        .tracks({ sort: "play_count", order: "desc", limit: 8 }, opts)
        .catch(() => ({ tracks: [] })),
    ])
      .then(([recentRes, addedRes, popularRes, unplayedRes, allGenres, tracksRes]) => {
        if (controller.signal.aborted) return;
        setRecentAlbums(extractAlbums(recentRes));
        setAddedAlbums(extractAlbums(addedRes));
        setPopularAlbums(extractAlbums(popularRes));
        setUnplayedAlbums(extractAlbums(unplayedRes));
        setGenres(Array.isArray(allGenres) ? allGenres : []);
        const tracks = Array.isArray(tracksRes?.tracks) ? tracksRes.tracks : [];
        setTopTracks(tracks);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, []);

  const allAlbumsPool = useMemo(() => {
    const map = new Map();
    for (const list of [recentAlbums, popularAlbums, addedAlbums, unplayedAlbums]) {
      for (const al of list) {
        if (al?.id != null && !map.has(al.id)) {
          map.set(al.id, al);
        }
      }
    }
    return [...map.values()];
  }, [recentAlbums, popularAlbums, addedAlbums, unplayedAlbums]);

  const handlePlayAlbum = useCallback(
    async (album, shouldShuffle = false) => {
      actionAbortRef.current?.abort();
      const controller = new AbortController();
      actionAbortRef.current = controller;
      try {
        const rawTracks = await api.album(album.id, { signal: controller.signal });
        if (!mountedRef.current || controller.signal.aborted) return;
        const listRaw = Array.isArray(rawTracks) ? rawTracks : rawTracks?.tracks || [];
        const tracks = listRaw.filter((t) => t.available !== false);
        if (tracks.length > 0) {
          const list = shouldShuffle
            ? shuffleTracks(tracks)
            : tracks;
          playTrack(list[0], list);
        }
      } catch (err) {
        if (err?.name === "AbortError" || controller.signal.aborted || !mountedRef.current) return;
        toast(`Failed to play album: ${err.message}`, "error");
      }
    },
    [playTrack],
  );

  const handlePlayTrack = useCallback(
    (track, queue = []) => {
      const q = queue.length > 0 ? queue : [track];
      playTrack(track, q);
    },
    [playTrack],
  );

  const handlePlayLikedSongs = async () => {
    actionAbortRef.current?.abort();
    const controller = new AbortController();
    actionAbortRef.current = controller;
    try {
      const data = await api.favorites({ type: "tracks", all: true }, { signal: controller.signal });
      if (!mountedRef.current || controller.signal.aborted) return;
      const rawTracks = data?.tracks || (Array.isArray(data) ? data : []);
      const tracks = rawTracks.filter((t) => t.available !== false);
      if (tracks.length > 0) {
        playTrack(tracks[0], tracks);
        toast(`Playing Liked Songs (${tracks.length} tracks)`, "success");
      } else {
        toast("No liked tracks yet — click heart to like tracks", "info");
      }
    } catch (err) {
      if (err?.name === "AbortError" || controller.signal.aborted || !mountedRef.current) return;
      toast(`Failed to play liked songs: ${err.message}`, "error");
    }
  };

  // 1. Top Spotify 2x4 "On Repeat" Quick Grid
  const onRepeatItems = useMemo(() => {
    const source = recentAlbums.length > 0 ? recentAlbums : allAlbumsPool;
    const sortedAlbums = [...source].sort((a, b) => {
      const aPlayed = a.last_played_at
        ? new Date(a.last_played_at).getTime()
        : 0;
      const bPlayed = b.last_played_at
        ? new Date(b.last_played_at).getTime()
        : 0;
      if (bPlayed !== aPlayed) return bPlayed - aPlayed;
      return (b.play_count || 0) - (a.play_count || 0);
    });

    const items = [];
    for (let i = 0; i < Math.min(7, sortedAlbums.length); i++) {
      const al = sortedAlbums[i];
      items.push({
        id: `album-${al.id}`,
        title: al.title,
        cover_path: al.cover_path,
        type: "album",
        data: al,
      });
    }

    // Fallback: fill up to 7 with top tracks if albums count is low
    if (items.length < 7 && topTracks.length > 0) {
      for (const tr of topTracks) {
        if (items.length >= 7) break;
        if (!items.some((it) => it.title === tr.title)) {
          items.push({
            id: `track-${tr.id}`,
            title: tr.title || tr.file_name,
            cover_path: tr.cover_path,
            type: "track",
            data: tr,
          });
        }
      }
    }

    return items;
  }, [recentAlbums, allAlbumsPool, topTracks]);

  const handleItemClick = (item) => {
    if (item.type === "album") {
      onAlbumClick?.(item.data);
    } else if (item.type === "track") {
      handlePlayTrack(item.data, [item.data]);
    }
  };

  const handleItemPlay = async (item) => {
    if (item.type === "album") {
      await handlePlayAlbum(item.data);
    } else if (item.type === "track") {
      handlePlayTrack(item.data, [item.data]);
    }
  };

  // 2. Spotlight Album ("Album of the Moment")
  const spotlightPool = useMemo(() => {
    const source = popularAlbums.length > 0 ? popularAlbums : allAlbumsPool;
    if (source.length === 0) return [];
    return [...source].sort((a, b) => {
      const aVal = (a.play_count || 0) * 2 + (a.track_count || 0);
      const bVal = (b.play_count || 0) * 2 + (b.track_count || 0);
      return bVal - aVal;
    });
  }, [popularAlbums, allAlbumsPool]);

  const spotlightAlbum = useMemo(() => {
    if (spotlightPool.length === 0) return null;
    const baseIndex = getSeededIndex(spotlightPool.length, "spotlight");
    const actualIndex = (baseIndex + spotlightOffset) % spotlightPool.length;
    return spotlightPool[actualIndex];
  }, [spotlightPool, spotlightOffset]);

  const handleRefreshSpotlight = () => {
    setSpotlightOffset((prev) => prev + 1);
  };

  const { onContextMenu: handleSpotlightContextMenu, menuElement: spotlightContextMenu } = useAlbumContextMenu({
    album: spotlightAlbum,
    onOpen: onAlbumClick,
    onPlay: handlePlayAlbum,
    onArtistClick,
  });

  // 3. Jump back in (Strictly by last_played_at DESC, fallback to remaining)
  const jumpBackIn = useMemo(() => {
    const source = recentAlbums.length > 0 ? recentAlbums : allAlbumsPool;
    const played = source.filter((a) => a.last_played_at != null);
    played.sort((a, b) => new Date(b.last_played_at) - new Date(a.last_played_at));
    const playedIds = new Set(played.map((a) => a.id));
    const remaining = allAlbumsPool.filter((a) => !playedIds.has(a.id));
    return [...played, ...remaining];
  }, [recentAlbums, allAlbumsPool]);

  // 4. Rediscover (Forgotten Gems)
  const rediscoverPool = useMemo(() => {
    const source = unplayedAlbums.length > 0 ? unplayedAlbums : allAlbumsPool;
    return source.filter((a) => !a.last_played_at || (a.play_count || 0) === 0);
  }, [unplayedAlbums, allAlbumsPool]);

  const rediscoverAlbums = useMemo(() => {
    const pool = rediscoverPool.length >= 6 ? rediscoverPool : (unplayedAlbums.length > 0 ? unplayedAlbums : allAlbumsPool);
    if (pool.length === 0) return [];
    const base = getSeededIndex(pool.length, `rediscover-${rediscoverOffset}`);
    const results = [];
    // Visit every candidate once, including when the pool size is divisible by three.
    for (let i = 0; i < pool.length; i++) {
      results.push(pool[(base + i) % pool.length]);
    }
    return results;
  }, [rediscoverPool, unplayedAlbums, allAlbumsPool, rediscoverOffset]);

  const handleShuffleRediscover = () => {
    setRediscoverOffset((prev) => prev + 1);
  };

  // 5. Recently Added
  const recentlyAdded = useMemo(() => {
    const source = addedAlbums.length > 0 ? addedAlbums : allAlbumsPool;
    return [...source]
      .sort((a, b) => {
        if (b.created_at && a.created_at) {
          return new Date(b.created_at) - new Date(a.created_at);
        }
        return (b.id || 0) - (a.id || 0);
      });
  }, [addedAlbums, allAlbumsPool]);

  if (loading)
    return (
      <div className="h-96 flex items-center justify-center text-surface-400">
        <Loader2 className="w-6 h-6 animate-spin" />
      </div>
    );

  const albumRow = (list, minimum = 6) => (
    <AlbumShelf albums={list} minimum={minimum} onAlbumClick={onAlbumClick} onArtistClick={onArtistClick} onPlay={handlePlayAlbum} />
  );

  return (
    <div className="home-content">
      <section className="repeat-section">
        <div className="section-heading">
          <h2>On repeat</h2>
        </div>
        <div className="repeat-grid">
          <LikedSongsTile
            onOpen={() => onNavigate?.("favorites")}
            onPlay={handlePlayLikedSongs}
          />
          {onRepeatItems.map((item) => (
            <RepeatTile
              key={item.id}
              item={item}
              onOpen={handleItemClick}
              onPlay={handleItemPlay}
              onAlbumClick={onAlbumClick}
              onArtistClick={onArtistClick}
              onPlayAlbum={handlePlayAlbum}
            />
          ))}
        </div>
      </section>

      {spotlightAlbum && (
        <section className="album-spotlight" onContextMenu={handleSpotlightContextMenu}>
          {spotlightAlbum.cover_path && (
            <div
              className="spotlight-atmosphere"
              style={{
                backgroundImage: cssUrl(api.coverUrl(spotlightAlbum.cover_path)),
              }}
            />
          )}
          <div className="spotlight-copy">
            <div className="spotlight-kicker">
              <span>Album of the moment</span>
              <button
                onClick={handleRefreshSpotlight}
                aria-label="Switch spotlight album"
              >
                <Dices size={16} strokeWidth={1.5} />
              </button>
            </div>
            <h1>
              <button
                className="text-left"
                title={spotlightAlbum.title}
                onClick={() => onAlbumClick?.(spotlightAlbum)}
              >
                {spotlightAlbum.title}
              </button>
            </h1>
            <p className="spotlight-meta">
              <button
                onClick={() =>
                  onArtistClick?.({
                    id: spotlightAlbum.artist_id,
                    name: spotlightAlbum.artist,
                  })
                }
              >
                {spotlightAlbum.artist}
              </button>
              {spotlightAlbum.year && (
                <>
                  <span>·</span>
                  <span>{spotlightAlbum.year}</span>
                </>
              )}
              {spotlightAlbum.track_count > 0 && (
                <span className="spotlight-track-count">· {spotlightAlbum.track_count} {spotlightAlbum.track_count === 1 ? 'track' : 'tracks'}</span>
              )}
              {spotlightAlbum.duration > 0 && (
                <>
                  <span>·</span>
                  <span>{formatDuration(spotlightAlbum.duration)}</span>
                </>
              )}
            </p>
            <div className="spotlight-actions">
              <button
                className="btn-primary"
                onClick={() => handlePlayAlbum(spotlightAlbum)}
              >
                <Play size={16} fill="currentColor" />
                Play album
              </button>
              <button
                className="btn-glass"
                onClick={() => handlePlayAlbum(spotlightAlbum, true)}
              >
                <Shuffle size={16} strokeWidth={1.5} />
                Shuffle
              </button>
              <button
                className="spotlight-link"
                aria-label="View album"
                onClick={() => onAlbumClick?.(spotlightAlbum)}
              >
                <span>View album</span>
                <ArrowRight size={16} strokeWidth={1.5} />
              </button>
            </div>
          </div>
          <button
            className="spotlight-art"
            onClick={() => onAlbumClick?.(spotlightAlbum)}
            aria-label={`Open ${spotlightAlbum.title}`}
          >
            {spotlightAlbum.cover_path ? (
              <img
                src={api.coverUrl(spotlightAlbum.cover_path)}
                alt={spotlightAlbum.title}
              />
            ) : (
              <Disc size={80} />
            )}
          </button>
          {spotlightContextMenu}
        </section>
      )}

      {jumpBackIn.length > 0 && (
        <section>
          <div className="section-heading">
            <h2 onClick={() => onNavigate?.("albums")}>Jump back in</h2>
            <button onClick={() => onNavigate?.("albums")}>
              View library
              <ArrowRight size={14} />
            </button>
          </div>
          {albumRow(jumpBackIn)}
        </section>
      )}
      {rediscoverAlbums.length > 0 && (
        <section>
          <div className="section-heading">
            <div>
              <h2>Rediscover</h2>
              <p>Something you haven't played in a while</p>
            </div>
            <button onClick={handleShuffleRediscover}>
              <RotateCw size={14} />
              Shuffle row
            </button>
          </div>
          {albumRow(rediscoverAlbums)}
        </section>
      )}
      {recentlyAdded.length > 0 && (
        <section>
          <div className="section-heading">
            <h2>Recently added</h2>
            <button onClick={() => onNavigate?.("albums")}>
              View all
              <ArrowRight size={14} />
            </button>
          </div>
          {albumRow(recentlyAdded, 12)}
        </section>
      )}
      {genres.length > 0 && (
        <section>
          <div className="section-heading">
            <h2>Explore genres</h2>
          </div>
          <div className="genre-list">
            {genres.slice(0, 14).map((g) => (
              <GenrePill
                key={g.name}
                genre={g.name}
                count={g.track_count}
                onClick={() => onNavigate?.("search", g.name)}
              />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

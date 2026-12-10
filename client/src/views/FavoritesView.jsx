import { useTrackSelection } from '../hooks/useTrackSelection.jsx';
import { shuffled as shuffleTracks } from '../utils/playback.js';
import { useState, useEffect, useRef } from 'react';
import {
  Heart,
  Play,
  Shuffle,
  Disc,
  Music2,
  Users,
  Loader2,
  Search,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import { api } from '../api.js';
import { TrackRow } from '../components/cards/TrackRow.jsx';
import { AlbumCard } from '../components/cards/AlbumCard.jsx';
import { ArtistCard } from '../components/cards/ArtistCard.jsx';
import { usePlayer } from '../context/PlayerContext.jsx';
import { useFavorites } from '../context/FavoritesContext.jsx';
import { toast } from '../components/layout/Toast.jsx';

export const DEFAULT_FAVORITES_PAGE_SIZE = 50;

export function FavoritesView({
  user,
  onAlbumClick,
  onGoToArtist,
  onEditTags,
  onAddToPlaylist,
}) {
  const [tab, setTab] = useState('tracks'); // 'tracks' | 'albums' | 'artists'
  const [tracks, setTracks] = useState([]);
  const selection = useTrackSelection(tracks, onAddToPlaylist);
  const [summaryTracks, setSummaryTracks] = useState(0);
  const [filteredTracksTotal, setFilteredTracksTotal] = useState(0);
  const [trackPage, setTrackPage] = useState(1);
  const [trackFilter, setTrackFilter] = useState('');
  const [debouncedTrackQuery, setDebouncedTrackQuery] = useState('');

  const [albums, setAlbums] = useState([]);
  const [summaryAlbums, setSummaryAlbums] = useState(0);
  const [filteredAlbumsTotal, setFilteredAlbumsTotal] = useState(0);
  const [albumPage, setAlbumPage] = useState(1);
  const [albumFilter, setAlbumFilter] = useState('');
  const [debouncedAlbumQuery, setDebouncedAlbumQuery] = useState('');

  const [artists, setArtists] = useState([]);
  const [summaryArtists, setSummaryArtists] = useState(0);
  const [filteredArtistsTotal, setFilteredArtistsTotal] = useState(0);
  const [artistPage, setArtistPage] = useState(1);
  const [artistFilter, setArtistFilter] = useState('');
  const [debouncedArtistQuery, setDebouncedArtistQuery] = useState('');

  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState(false);

  const { currentTrack, playTrack } = usePlayer();
  const { mutationVersion } = useFavorites();

  const reqIdRef = useRef(0);
  const abortRef = useRef(null);
  const actionAbortRef = useRef(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      actionAbortRef.current?.abort();
    };
  }, []);

  // Debounce track search
  useEffect(() => {
    const trimmed = trackFilter.trim();
    if (trimmed === debouncedTrackQuery) return undefined;
    const timer = setTimeout(() => {
      setDebouncedTrackQuery(trimmed);
      setTrackPage(1);
    }, 150);
    return () => clearTimeout(timer);
  }, [trackFilter, debouncedTrackQuery]);

  // Debounce album search
  useEffect(() => {
    const trimmed = albumFilter.trim();
    if (trimmed === debouncedAlbumQuery) return undefined;
    const timer = setTimeout(() => {
      setDebouncedAlbumQuery(trimmed);
      setAlbumPage(1);
    }, 150);
    return () => clearTimeout(timer);
  }, [albumFilter, debouncedAlbumQuery]);

  // Debounce artist search
  useEffect(() => {
    const trimmed = artistFilter.trim();
    if (trimmed === debouncedArtistQuery) return undefined;
    const timer = setTimeout(() => {
      setDebouncedArtistQuery(trimmed);
      setArtistPage(1);
    }, 150);
    return () => clearTimeout(timer);
  }, [artistFilter, debouncedArtistQuery]);

  // Load Tracks when on tracks tab
  useEffect(() => {
    if (tab !== 'tracks') return;
    const reqId = ++reqIdRef.current;
    if (abortRef.current) {
      abortRef.current.abort();
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);

    const offset = (trackPage - 1) * DEFAULT_FAVORITES_PAGE_SIZE;
    const params = {
      type: 'tracks',
      limit: DEFAULT_FAVORITES_PAGE_SIZE,
      offset,
    };
    if (debouncedTrackQuery) params.q = debouncedTrackQuery;

    api
      .favorites(params, { signal: controller.signal })
      .then((res) => {
        if (reqId !== reqIdRef.current || controller.signal.aborted) return;
        const list = Array.isArray(res) ? res : (res?.tracks || []);
        const total = typeof res?.total === 'number' ? res.total : (res?.total_tracks ?? list.length);
        setTracks(list);
        setFilteredTracksTotal(total);
        if (!debouncedTrackQuery) setSummaryTracks(total);
      })
      .catch((err) => {
        if (err?.name === 'AbortError' || controller.signal.aborted) return;
        setTracks([]);
        setFilteredTracksTotal(0);
      })
      .finally(() => {
        if (reqId === reqIdRef.current && !controller.signal.aborted) {
          setLoading(false);
        }
      });

    return () => controller.abort();
  }, [tab, trackPage, debouncedTrackQuery, mutationVersion]);

  // Load Albums when on albums tab
  useEffect(() => {
    if (tab !== 'albums') return;
    const reqId = ++reqIdRef.current;
    if (abortRef.current) {
      abortRef.current.abort();
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);

    const offset = (albumPage - 1) * DEFAULT_FAVORITES_PAGE_SIZE;
    const params = {
      type: 'albums',
      limit: DEFAULT_FAVORITES_PAGE_SIZE,
      offset,
    };
    if (debouncedAlbumQuery) params.q = debouncedAlbumQuery;

    api
      .favorites(params, { signal: controller.signal })
      .then((res) => {
        if (reqId !== reqIdRef.current || controller.signal.aborted) return;
        const list = Array.isArray(res) ? res : (res?.albums || []);
        const total = typeof res?.total === 'number' ? res.total : (res?.total_albums ?? list.length);
        setAlbums(list);
        setFilteredAlbumsTotal(total);
        if (!debouncedAlbumQuery) setSummaryAlbums(total);
      })
      .catch((err) => {
        if (err?.name === 'AbortError' || controller.signal.aborted) return;
        setAlbums([]);
        setFilteredAlbumsTotal(0);
      })
      .finally(() => {
        if (reqId === reqIdRef.current && !controller.signal.aborted) {
          setLoading(false);
        }
      });

    return () => controller.abort();
  }, [tab, albumPage, debouncedAlbumQuery, mutationVersion]);

  // Load Artists when on artists tab
  useEffect(() => {
    if (tab !== 'artists') return;
    const reqId = ++reqIdRef.current;
    if (abortRef.current) {
      abortRef.current.abort();
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);

    const offset = (artistPage - 1) * DEFAULT_FAVORITES_PAGE_SIZE;
    const params = {
      type: 'artists',
      limit: DEFAULT_FAVORITES_PAGE_SIZE,
      offset,
    };
    if (debouncedArtistQuery) params.q = debouncedArtistQuery;

    api
      .favorites(params, { signal: controller.signal })
      .then((res) => {
        if (reqId !== reqIdRef.current || controller.signal.aborted) return;
        const list = Array.isArray(res) ? res : (res?.artists || []);
        const total = typeof res?.total === 'number' ? res.total : (res?.total_artists ?? list.length);
        setArtists(list);
        setFilteredArtistsTotal(total);
        if (!debouncedArtistQuery) setSummaryArtists(total);
      })
      .catch((err) => {
        if (err?.name === 'AbortError' || controller.signal.aborted) return;
        setArtists([]);
        setFilteredArtistsTotal(0);
      })
      .finally(() => {
        if (reqId === reqIdRef.current && !controller.signal.aborted) {
          setLoading(false);
        }
      });

    return () => controller.abort();
  }, [tab, artistPage, debouncedArtistQuery, mutationVersion]);

  // Load unfiltered summary counts for header and tab badges
  useEffect(() => {
    const controller = new AbortController();
    api
      .favorites({ limit: 1 }, { signal: controller.signal })
      .then((res) => {
        if (controller.signal.aborted) return;
        if (typeof res?.total_tracks === 'number') setSummaryTracks(res.total_tracks);
        if (typeof res?.total_albums === 'number') setSummaryAlbums(res.total_albums);
        if (typeof res?.total_artists === 'number') setSummaryArtists(res.total_artists);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [mutationVersion]);

  const fetchAllMatchingFavoriteTracks = async (signal) => {
    const params = {
      type: 'tracks',
      all: true,
    };
    if (debouncedTrackQuery) params.q = debouncedTrackQuery;
    const res = await api.favorites(params, { signal });
    const list = Array.isArray(res) ? res : (res?.tracks || []);
    return list.filter((t) => t.available !== false);
  };

  const handlePlayAll = async () => {
    actionAbortRef.current?.abort();
    const controller = new AbortController();
    actionAbortRef.current = controller;
    setActionLoading(true);
    try {
      const allAvailable = await fetchAllMatchingFavoriteTracks(controller.signal);
      if (!mountedRef.current || controller.signal.aborted) return;
      if (allAvailable.length > 0) {
        playTrack(allAvailable[0], allAvailable);
        toast(`Playing ${allAvailable.length} liked tracks`, 'success');
      } else {
        toast('No available liked tracks to play', 'info');
      }
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted || !mountedRef.current) return;
      toast(`Failed to play liked songs: ${err.message}`, 'error');
    } finally {
      if (mountedRef.current && actionAbortRef.current === controller) {
        setActionLoading(false);
      }
    }
  };

  const handleShufflePlay = async () => {
    actionAbortRef.current?.abort();
    const controller = new AbortController();
    actionAbortRef.current = controller;
    setActionLoading(true);
    try {
      const allAvailable = await fetchAllMatchingFavoriteTracks(controller.signal);
      if (!mountedRef.current || controller.signal.aborted) return;
      if (allAvailable.length > 0) {
        const shuffled = shuffleTracks(allAvailable);
        playTrack(shuffled[0], shuffled);
        toast(`Playing ${shuffled.length} liked tracks in shuffle`, 'success');
      } else {
        toast('No available liked tracks to play', 'info');
      }
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted || !mountedRef.current) return;
      toast(`Failed to play liked songs: ${err.message}`, 'error');
    } finally {
      if (mountedRef.current && actionAbortRef.current === controller) {
        setActionLoading(false);
      }
    }
  };

  const handlePlayAlbum = async (album) => {
    actionAbortRef.current?.abort();
    const controller = new AbortController();
    actionAbortRef.current = controller;
    try {
      const res = await api.album(album.id, { signal: controller.signal });
      if (!mountedRef.current || controller.signal.aborted) return;
      const rawTracks = res?.tracks || (Array.isArray(res) ? res : []);
      const available = rawTracks.filter((t) => t.available !== false);
      if (available.length > 0) playTrack(available[0], available);
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted || !mountedRef.current) return;
      toast(`Failed to play album: ${err?.message || 'Try again'}`, 'error');
    }
  };

  const trackTotalPages = Math.ceil(filteredTracksTotal / DEFAULT_FAVORITES_PAGE_SIZE) || 1;
  const albumTotalPages = Math.ceil(filteredAlbumsTotal / DEFAULT_FAVORITES_PAGE_SIZE) || 1;
  const artistTotalPages = Math.ceil(filteredArtistsTotal / DEFAULT_FAVORITES_PAGE_SIZE) || 1;

  useEffect(() => {
    if (!loading && tab === 'tracks' && trackPage > trackTotalPages) {
      setTrackPage(trackTotalPages);
    }
  }, [loading, tab, trackPage, trackTotalPages]);

  useEffect(() => {
    if (!loading && tab === 'albums' && albumPage > albumTotalPages) {
      setAlbumPage(albumTotalPages);
    }
  }, [loading, tab, albumPage, albumTotalPages]);

  useEffect(() => {
    if (!loading && tab === 'artists' && artistPage > artistTotalPages) {
      setArtistPage(artistTotalPages);
    }
  }, [loading, tab, artistPage, artistTotalPages]);

  return (
    <div className="space-y-6 sm:space-y-8 animate-fade-in">
      {/* Header */}
      <div className="glass-panel p-6 sm:p-8 rounded-3xl border border-white/[0.08] relative overflow-hidden flex flex-col sm:flex-row justify-between items-center gap-4">
        <div className="flex items-center gap-4 text-center sm:text-left">
          <div className="w-14 h-14 rounded-2xl bg-gradient-to-tr from-accent to-accent-hover text-surface-950 flex items-center justify-center shadow-glow shrink-0">
            <Heart className="w-7 h-7 fill-surface-950" />
          </div>
          <div>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight">
              My Favorites
            </h1>
            <p className="text-xs text-surface-400 mt-1">
              {summaryTracks} liked tracks · {summaryAlbums} liked albums · {summaryArtists} liked artists
            </p>
          </div>
        </div>

        {tab === 'tracks' && summaryTracks > 0 && (
          <div className="flex items-center gap-2.5">
            <button
              onClick={handlePlayAll}
              disabled={actionLoading}
              className="btn-primary py-2.5 px-5 text-xs shadow-glow disabled:opacity-50"
            >
              {actionLoading ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Play className="w-4 h-4 fill-surface-950" />
              )}
              <span>Play All</span>
            </button>
            <button
              onClick={handleShufflePlay}
              disabled={actionLoading}
              className="btn-glass py-2.5 px-4 text-xs disabled:opacity-50"
            >
              <Shuffle className="w-4 h-4 text-accent" />
              <span>Shuffle</span>
            </button>
          </div>
        )}
      </div>

      {/* Tabs & Search */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-white/[0.06] pb-3">
        <div className="flex items-center gap-2">
          <button
            onClick={() => setTab('tracks')}
            className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold transition-all ${
              tab === 'tracks'
                ? 'bg-accent/15 text-accent border border-accent/25 shadow-glow'
                : 'text-surface-400 hover:text-white'
            }`}
          >
            <Music2 className="w-3.5 h-3.5" />
            <span>Liked Tracks ({summaryTracks})</span>
          </button>

          <button
            onClick={() => setTab('albums')}
            className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold transition-all ${
              tab === 'albums'
                ? 'bg-accent/15 text-accent border border-accent/25 shadow-glow'
                : 'text-surface-400 hover:text-white'
            }`}
          >
            <Disc className="w-3.5 h-3.5" />
            <span>Liked Albums ({summaryAlbums})</span>
          </button>

          <button
            onClick={() => setTab('artists')}
            className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold transition-all ${
              tab === 'artists'
                ? 'bg-accent/15 text-accent border border-accent/25 shadow-glow'
                : 'text-surface-400 hover:text-white'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            <span>Liked Artists ({summaryArtists})</span>
          </button>
        </div>

        {/* Tab Search Filter */}
        <div className="relative w-full sm:w-64">
          <Search className="global-search-icon w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          {tab === 'tracks' ? (
            <input
              type="text"
              placeholder="Search liked tracks..."
              value={trackFilter}
              onChange={(e) => setTrackFilter(e.target.value)}
              className="glass-input w-full pl-8 pr-3 py-1.5 text-xs rounded-xl"
            />
          ) : tab === 'albums' ? (
            <input
              type="text"
              placeholder="Search liked albums..."
              value={albumFilter}
              onChange={(e) => setAlbumFilter(e.target.value)}
              className="glass-input w-full pl-8 pr-3 py-1.5 text-xs rounded-xl"
            />
          ) : (
            <input
              type="text"
              placeholder="Search liked artists..."
              value={artistFilter}
              onChange={(e) => setArtistFilter(e.target.value)}
              className="glass-input w-full pl-8 pr-3 py-1.5 text-xs rounded-xl"
            />
          )}
        </div>
      </div>

      {/* Content */}
      {loading ? (
        <div className="h-64 flex flex-col items-center justify-center gap-3 text-surface-400">
          <Loader2 className="w-8 h-8 animate-spin text-accent" />
          <span className="text-xs font-medium">Loading favorites...</span>
        </div>
      ) : tab === 'tracks' ? (
        tracks.length === 0 ? (
          <div className="h-64 flex flex-col items-center justify-center gap-2 text-surface-500">
            <Heart className="w-10 h-10 stroke-1 opacity-40" />
            <p className="text-sm font-semibold">
              {debouncedTrackQuery ? 'No tracks match your search' : 'No favorite tracks yet'}
            </p>
            <p className="text-xs text-surface-600">
              {debouncedTrackQuery
                ? 'Try searching with another keyword'
                : 'Click the heart icon on any song to add it here'}
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="glass-panel rounded-3xl overflow-hidden border border-white/[0.06]">
              {selection.toolbar}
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
                  {tracks.map((track, idx) => (
                    <TrackRow
                        {...selection.rowProps(track)}
                      key={track.id}
                      track={track}
                      index={(trackPage - 1) * DEFAULT_FAVORITES_PAGE_SIZE + idx}
                      onPlay={(t) => {
                        const playable = tracks.filter((tr) => tr.available !== false);
                        playTrack(t, playable.length > 0 ? playable : [t]);
                      }}
                      isPlaying={currentTrack?.id === track.id}
                      user={user}
                      onEditTags={onEditTags}
                      onGoToAlbum={onAlbumClick}
                      onGoToArtist={onGoToArtist}
                      onAddToPlaylist={onAddToPlaylist}
                    />
                  ))}
                </tbody>
              </table>
            </div>

            {/* Pagination Controls */}
            {trackTotalPages > 1 && (
              <div className="flex items-center justify-between px-2 py-3 text-xs text-surface-400">
                <span>
                  Showing {(trackPage - 1) * DEFAULT_FAVORITES_PAGE_SIZE + 1}–
                  {Math.min(trackPage * DEFAULT_FAVORITES_PAGE_SIZE, filteredTracksTotal)} of {filteredTracksTotal}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setTrackPage((p) => Math.max(1, p - 1))}
                    disabled={trackPage <= 1}
                    className="p-1.5 rounded-lg border border-white/[0.08] hover:bg-white/[0.06] disabled:opacity-30 disabled:pointer-events-none text-white transition-colors"
                    title="Previous Page"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <span className="font-mono px-2 font-medium text-surface-200">
                    Page {trackPage} of {trackTotalPages}
                  </span>
                  <button
                    onClick={() => setTrackPage((p) => Math.min(trackTotalPages, p + 1))}
                    disabled={trackPage >= trackTotalPages}
                    className="p-1.5 rounded-lg border border-white/[0.08] hover:bg-white/[0.06] disabled:opacity-30 disabled:pointer-events-none text-white transition-colors"
                    title="Next Page"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            )}
          </div>
        )
      ) : tab === 'albums' ? (
        albums.length === 0 ? (
          <div className="h-64 flex flex-col items-center justify-center gap-2 text-surface-500">
            <Disc className="w-10 h-10 stroke-1 opacity-40" />
            <p className="text-sm font-semibold">
              {debouncedAlbumQuery ? 'No albums match your search' : 'No favorite albums yet'}
            </p>
            <p className="text-xs text-surface-600">
              {debouncedAlbumQuery
                ? 'Try searching with another keyword'
                : 'Like an album to find it here quickly'}
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="album-grid">
              {albums.map((album) => (
                <AlbumCard
                  key={album.id}
                  album={album}
                  onClick={onAlbumClick}
                  onArtistClick={onGoToArtist}
                  onPlay={handlePlayAlbum}
                />
              ))}
            </div>

            {/* Album Pagination Controls */}
            {albumTotalPages > 1 && (
              <div className="flex items-center justify-between px-2 py-3 text-xs text-surface-400">
                <span>
                  Showing {(albumPage - 1) * DEFAULT_FAVORITES_PAGE_SIZE + 1}–
                  {Math.min(albumPage * DEFAULT_FAVORITES_PAGE_SIZE, filteredAlbumsTotal)} of {filteredAlbumsTotal}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setAlbumPage((p) => Math.max(1, p - 1))}
                    disabled={albumPage <= 1}
                    className="p-1.5 rounded-lg border border-white/[0.08] hover:bg-white/[0.06] disabled:opacity-30 disabled:pointer-events-none text-white transition-colors"
                    title="Previous Page"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <span className="font-mono px-2 font-medium text-surface-200">
                    Page {albumPage} of {albumTotalPages}
                  </span>
                  <button
                    onClick={() => setAlbumPage((p) => Math.min(albumTotalPages, p + 1))}
                    disabled={albumPage >= albumTotalPages}
                    className="p-1.5 rounded-lg border border-white/[0.08] hover:bg-white/[0.06] disabled:opacity-30 disabled:pointer-events-none text-white transition-colors"
                    title="Next Page"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            )}
          </div>
        )
      ) : artists.length === 0 ? (
        <div className="h-64 flex flex-col items-center justify-center gap-2 text-surface-500">
          <Users className="w-10 h-10 stroke-1 opacity-40" />
          <p className="text-sm font-semibold">
            {debouncedArtistQuery ? 'No artists match your search' : 'No favorite artists yet'}
          </p>
          <p className="text-xs text-surface-600">
            {debouncedArtistQuery
              ? 'Try searching with another keyword'
              : 'Like an artist to find them here quickly'}
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4">
            {artists.map((artist) => (
              <ArtistCard
                key={artist.id}
                artist={artist}
                image={api.coverUrl(`/cover/artist/${artist.id}?fallback=none`)}
                onClick={onGoToArtist}
              />
            ))}
          </div>

          {artistTotalPages > 1 && (
            <div className="flex items-center justify-between px-2 py-3 text-xs text-surface-400">
              <span>
                Showing {(artistPage - 1) * DEFAULT_FAVORITES_PAGE_SIZE + 1}–
                {Math.min(artistPage * DEFAULT_FAVORITES_PAGE_SIZE, filteredArtistsTotal)} of {filteredArtistsTotal}
              </span>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setArtistPage((p) => Math.max(1, p - 1))}
                  disabled={artistPage <= 1}
                  className="p-1.5 rounded-lg border border-white/[0.08] hover:bg-white/[0.06] disabled:opacity-30 disabled:pointer-events-none text-white transition-colors"
                  title="Previous Page"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="font-mono px-2 font-medium text-surface-200">
                  Page {artistPage} of {artistTotalPages}
                </span>
                <button
                  onClick={() => setArtistPage((p) => Math.min(artistTotalPages, p + 1))}
                  disabled={artistPage >= artistTotalPages}
                  className="p-1.5 rounded-lg border border-white/[0.08] hover:bg-white/[0.06] disabled:opacity-30 disabled:pointer-events-none text-white transition-colors"
                  title="Next Page"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

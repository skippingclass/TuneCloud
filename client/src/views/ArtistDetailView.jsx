import { useTrackSelection } from '../hooks/useTrackSelection.jsx';
import { shuffled as shuffleTracks } from '../utils/playback.js';
import { groupTracksByDisc } from '../utils/discs.js';
import { Fragment, useState, useEffect, useMemo, useRef } from 'react';
import {
  ArrowLeft,
  Users,
  Disc,
  Play,
  Shuffle,
  Loader2,
  Heart,
  LayoutGrid,
  List,
  Sparkles,
  Clock,
  Music2,
  ChevronDown,
  ChevronUp,
  Maximize2,
} from 'lucide-react';
import { api } from '../api.js';
import { cssUrl } from '../utils/css.js';
import { TrackRow } from '../components/cards/TrackRow.jsx';
import { AlbumCard } from '../components/cards/AlbumCard.jsx';
import { CoverModal } from '../components/modals/CoverModal.jsx';
import { usePlayer } from '../context/PlayerContext.jsx';
import { useFavorites } from '../context/FavoritesContext.jsx';
import { toast } from '../components/layout/Toast.jsx';

function formatDuration(sec) {
  if (!sec || sec <= 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export function ArtistDetailView({
  artist,
  onBack,
  user,
  onGoToAlbum,
  onGoToArtist,
  onEditTags,
  onAddToPlaylist,
  onTitleResolved,
}) {
  const [resolvedArtist, setResolvedArtist] = useState(artist);
  const [albums, setAlbums] = useState([]);
  const [tracks, setTracks] = useState([]);
  const selection = useTrackSelection(tracks, onAddToPlaylist);
  const [loading, setLoading] = useState(true);
  const [artistMeta, setArtistMeta] = useState(null);
  const [loadError, setLoadError] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [discographyTab, setDiscographyTab] = useState('all'); // 'all' | 'albums' | 'singles'
  const [viewMode, setViewMode] = useState('grid'); // 'grid' | 'list'
  const [showAllTopTracks, setShowAllTopTracks] = useState(false);
  const [showPortraitModal, setShowPortraitModal] = useState(false);

  const { currentTrack, playTrack } = usePlayer();
  const { isArtistStarred, toggleFavoriteArtist } = useFavorites();
  const playAbortRef = useRef(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      playAbortRef.current?.abort();
    };
  }, []);

  const artistDbId = resolvedArtist?.id || artist?.id;
  const isStarred = artistDbId ? isArtistStarred(artistDbId) : false;

  useEffect(() => {
    const controller = new AbortController();
    const queryName = (artist.name || '').trim();
    setLoading(true);
    setLoadError(false);
    setResolvedArtist(artist);
    setAlbums([]);
    setTracks([]);
    setArtistMeta(null);
    setShowAllTopTracks(false);
    setDiscographyTab('all');
    const options = { signal: controller.signal };
    const request = artist.id ? api.artist(artist.id, options) : api.artistByName(queryName, options);
    const loadPortrait = name => {
      if (!name) return;
      api.spotifyArtist(name, options).then(data => {
        if (!controller.signal.aborted && data?.found && data.artist) setArtistMeta(data.artist);
      }).catch(() => {});
    };
    request.then(res => {
      if (controller.signal.aborted) return;
      if (!res?.artist) throw new Error('Artist not found');
      setResolvedArtist(res.artist);
      if (res.artist?.name) onTitleResolved?.(res.artist.name);
      setAlbums(res.albums || []);
      setTracks(res.tracks || []);
      loadPortrait(res.artist.name);
    }).catch(() => {
      if (!controller.signal.aborted) setLoadError(true);
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [artist.id, artist.name, loadAttempt]);

  const totalDuration = tracks.reduce((sum, t) => sum + (t.duration || 0), 0);
  const displayName = resolvedArtist?.name || artist.name || 'Artist';
  const heroImage = artistMeta?.image || null;

  // Compute top / popular tracks based on play_count (or top 10 order)
  const popularTracks = useMemo(() => {
    if (!tracks || tracks.length === 0) return [];
    const sorted = [...tracks].sort((a, b) => {
      const pcA = a.play_count || 0;
      const pcB = b.play_count || 0;
      if (pcB !== pcA) return pcB - pcA;
      return (b.year || 0) - (a.year || 0);
    });
    return sorted;
  }, [tracks]);

  const displayedTopTracks = showAllTopTracks
    ? popularTracks.slice(0, 10)
    : popularTracks.slice(0, 5);

  // Group tracks by album for clean discography listing
  const albumGroups = useMemo(() => {
    const list = [];
    const map = {};

    // 1. First add known albums from albums array
    for (const alb of albums) {
      const entry = {
        id: alb.id,
        title: alb.title,
        album_id: alb.id,
        cover_path: alb.cover_path,
        year: alb.year,
        genre: alb.genre,
        artist: alb.artist,
        artist_id: alb.artist_id,
        is_primary_album: alb.is_primary_album,
        track_count: alb.track_count || 0,
        duration: alb.duration || 0,
        tracks: [],
      };
      map[alb.id] = entry;
      list.push(entry);
    }

    // 2. Associate tracks with albums or loose groups
    for (const t of tracks) {
      if (t.album_id && map[t.album_id]) {
        map[t.album_id].tracks.push(t);
      } else {
        const titleKey = t.album || 'Singles & Standalone';
        let found = t.album_id ? map[t.album_id] : list.find(g => !g.album_id && g.title === titleKey);
        if (!found) {
          found = {
            id: t.album_id || `loose-${titleKey}`,
            title: titleKey,
            album_id: t.album_id,
            cover_path: t.album_cover_path || t.cover_path,
            year: t.year,
            genre: t.genre,
            artist: t.primary_artist || t.artist,
            artist_id: t.artist_id,
            tracks: [],
          };
          list.push(found);
          if (t.album_id) map[t.album_id] = found;
        }
        found.tracks.push(t);
      }
    }

    // Update track_count and cover_path fallback if missing
    for (const g of list) {
      if (!g.track_count || g.track_count === 0) {
        g.track_count = g.tracks.length;
      }
      if (!g.cover_path && g.tracks.length > 0) {
        g.cover_path = g.tracks[0].album_cover_path || g.tracks[0].cover_path;
      }
    }

    return list;
  }, [albums, tracks]);

  // Categorize releases: Full Albums vs Singles & EPs vs Appears On (Features)
  const { fullAlbums, singlesAndEPs, appearsOn } = useMemo(() => {
    const full = [];
    const singles = [];
    const appears = [];

    for (const alb of albumGroups) {
      const isAppearsOn = typeof alb.is_primary_album === 'boolean'
        ? !alb.is_primary_album
        : alb.artist_id && artistDbId
          ? String(alb.artist_id) !== String(artistDbId)
          : Boolean(alb.artist && displayName && alb.artist.toLowerCase() !== displayName.toLowerCase());

      if (isAppearsOn) {
        appears.push(alb);
        continue;
      }

      const isSingle =
        alb.track_count <= 3 ||
        alb.title.toLowerCase().includes(' - single') ||
        alb.title.toLowerCase().includes(' - ep') ||
        alb.title.toLowerCase().endsWith(' single') ||
        alb.title.toLowerCase().endsWith(' ep') ||
        alb.title === 'Singles & Standalone';

      if (isSingle) {
        singles.push(alb);
      } else {
        full.push(alb);
      }
    }

    return { fullAlbums: full, singlesAndEPs: singles, appearsOn: appears };
  }, [albumGroups, artistDbId, displayName]);

  const filteredReleases = useMemo(() => {
    if (discographyTab === 'albums') return fullAlbums;
    if (discographyTab === 'singles') return singlesAndEPs;
    return albumGroups.filter(album => !appearsOn.includes(album));
  }, [discographyTab, fullAlbums, singlesAndEPs, appearsOn, albumGroups]);

  const handlePlayAll = () => {
    const availableTracks = tracks.filter((t) => t.available !== false);
    if (availableTracks.length > 0) {
      playTrack(availableTracks[0], availableTracks);
    }
  };

  const handleShuffle = () => {
    const availableTracks = tracks.filter((t) => t.available !== false);
    if (availableTracks.length > 0) {
      const shuffled = shuffleTracks(availableTracks);
      playTrack(shuffled[0], shuffled);
    }
  };

  const handleToggleStar = () => {
    if (artistDbId) {
      toggleFavoriteArtist(artistDbId);
    }
  };

  const handlePlayAlbum = async album => {
    playAbortRef.current?.abort();
    const controller = new AbortController();
    playAbortRef.current = controller;
    try {
      // A release card plays the full album, including in Appears On. The
      // artist's Play All action above plays only tracks involving this artist.
      const raw = album.album_id ? await api.album(album.album_id, { signal: controller.signal }) : album.tracks;
      if (!mountedRef.current || controller.signal.aborted) return;
      const list = (Array.isArray(raw) ? raw : raw?.tracks || []).filter(t => t.available !== false);
      if (list.length) playTrack(list[0], list);
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted || !mountedRef.current) return;
      toast('Could not play this release. Try again.', 'error');
    }
  };

  const releaseCard = alb => (
    <AlbumCard
      key={alb.id}
      album={{ ...alb, id: alb.album_id ?? null, artist: alb.artist || displayName }}
      tracks={alb.album_id ? null : alb.tracks}
      onClick={alb.album_id ? () => onGoToAlbum?.({ ...alb, id: alb.album_id }) : undefined}
      onArtistClick={onGoToArtist}
      onPlay={() => handlePlayAlbum(alb)}
    />
  );

  return (
    <div className="space-y-8 sm:space-y-10 animate-fade-in pb-16">
      {/* Back Button */}
      <div>
        <button
          onClick={onBack}
          className="btn-glass text-xs py-1.5 px-3 rounded-xl gap-1.5 group inline-flex items-center"
        >
          <ArrowLeft className="w-3.5 h-3.5 text-surface-400 group-hover:text-accent group-hover:-translate-x-0.5 transition-all" />
          <span>Back</span>
        </button>
      </div>

      {/* Cinematic Hero Section */}
      <div className="glass-panel p-6 sm:p-10 rounded-3xl border border-white/[0.08] relative overflow-hidden shadow-2xl">
        {/* Ambient Blurred Backdrop */}
        {heroImage && (
          <div
            className="absolute -inset-16 bg-cover bg-center opacity-30 filter blur-3xl pointer-events-none scale-110"
            style={{ backgroundImage: cssUrl(heroImage) }}
          />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-surface-950 via-surface-950/60 to-transparent pointer-events-none" />

        <div className="relative z-10 flex flex-col md:flex-row items-center md:items-end gap-6 sm:gap-8 text-center md:text-left">
          {/* Large Artist Portrait */}
          <div
            onClick={() => heroImage && setShowPortraitModal(true)}
            className={`w-40 h-40 sm:w-48 sm:h-48 rounded-full overflow-hidden bg-surface-900 shrink-0 ring-4 ring-white/[0.12] shadow-2xl relative group ${
              heroImage ? 'cursor-pointer' : ''
            }`}
            title={heroImage ? 'Click to view full portrait' : ''}
          >
            {heroImage ? (
              <>
                <img
                  src={heroImage}
                  alt={displayName}
                  className="w-full h-full object-cover transition-transform duration-700 group-hover:scale-105"
                  draggable="false"
                />
                <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity">
                  <Maximize2 className="w-6 h-6 text-white drop-shadow-md" />
                </div>
              </>
            ) : (
              <div className="w-full h-full flex items-center justify-center bg-white/[0.03]">
                <Users className="w-20 h-20 text-surface-500 stroke-1" />
              </div>
            )}
          </div>

          {/* Artist Metadata & Controls */}
          <div className="flex-1 flex flex-col justify-end space-y-3">
            <div className="flex items-center justify-center md:justify-start gap-2">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-accent/15 border border-accent/25 text-accent text-[11px] font-bold tracking-wider uppercase">
                <Sparkles className="w-3 h-3 fill-current" />
                Artist
              </span>
            </div>

            <h1 className="text-3xl sm:text-5xl lg:text-6xl font-black text-white tracking-tight leading-none drop-shadow-md">
              {displayName}
            </h1>

            {/* Quick Stats Chips */}
            <div className="flex flex-wrap items-center justify-center md:justify-start gap-3 text-xs text-surface-400 font-medium pt-1">
              <span className="inline-flex items-center gap-1">
                <Disc className="w-3.5 h-3.5 text-surface-400" />
                {albumGroups.length} {albumGroups.length === 1 ? 'release' : 'releases'}
              </span>
              <span>·</span>
              <span className="inline-flex items-center gap-1">
                <Music2 className="w-3.5 h-3.5 text-surface-400" />
                {tracks.length} {tracks.length === 1 ? 'track' : 'tracks'}
              </span>
              <span>·</span>
              <span className="inline-flex items-center gap-1">
                <Clock className="w-3.5 h-3.5 text-surface-400" />
                {formatDuration(totalDuration)}
              </span>
            </div>

            {/* Actions: Play Discography, Shuffle, Star */}
            {tracks.length > 0 && (
              <div className="flex flex-wrap items-center justify-center md:justify-start gap-3 pt-3">
                <button
                  onClick={handlePlayAll}
                  className="btn-primary py-2.5 px-6 rounded-2xl flex items-center gap-2.5 text-xs font-bold shadow-glow hover:scale-[1.03] active:scale-[0.98] transition-all"
                >
                  <Play className="w-4 h-4 fill-current" />
                  <span>Play All</span>
                </button>

                <button
                  onClick={handleShuffle}
                  className="btn-glass py-2.5 px-5 rounded-2xl flex items-center gap-2 text-xs font-semibold hover:border-white/20 hover:scale-[1.02] active:scale-[0.98] transition-all"
                >
                  <Shuffle className="w-3.5 h-3.5 text-accent" />
                  <span>Shuffle</span>
                </button>

                {artistDbId && (
                  <button
                    onClick={handleToggleStar}
                    className={`btn-glass p-2.5 rounded-2xl transition-all ${
                      isStarred
                        ? 'text-rose-400 border-rose-500/30 bg-rose-500/10'
                        : 'text-surface-400 hover:text-white'
                    }`}
                    title={isStarred ? 'Remove from favorites' : 'Add to favorites'}
                  >
                    <Heart
                      className={`w-4 h-4 ${isStarred ? 'fill-current' : ''}`}
                    />
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {loading ? (
        <div className="h-48 flex flex-col items-center justify-center gap-3 text-surface-400">
          <Loader2 className="w-7 h-7 animate-spin text-accent" />
          <span className="text-xs font-medium">Loading artist discography...</span>
        </div>
      ) : loadError ? (
        <div role="status" className="glass-panel p-8 rounded-2xl text-surface-400">
          <p>Could not load this artist.</p>
          <button className="btn-glass mt-3" onClick={() => setLoadAttempt(value => value + 1)}>Retry</button>
        </div>
      ) : tracks.length === 0 && albumGroups.length === 0 ? (
        <div className="glass-panel p-12 text-center rounded-3xl border border-white/[0.06] text-surface-400">
          <Disc className="w-12 h-12 stroke-1 text-surface-500 mx-auto mb-3 opacity-60" />
          <p className="text-base font-semibold text-white">No tracks found for this artist</p>
          <p className="text-xs text-surface-500 mt-1">Their files may not be indexed or tagged yet.</p>
        </div>
      ) : (
        <div className="space-y-10">
          {/* Section 1: Popular Tracks (Top 5 / Top 10) */}
          {popularTracks.length > 0 && (
            <div className="space-y-4">
              <div className="flex items-center justify-between px-1">
                <h2 className="text-xl font-bold text-white tracking-tight flex items-center gap-2">
                  <span>Popular</span>
                </h2>
                {popularTracks.length > 5 && (
                  <button
                    onClick={() => setShowAllTopTracks((prev) => !prev)}
                    className="text-xs font-semibold text-accent hover:text-accent-hover transition-colors flex items-center gap-1"
                  >
                    <span>{showAllTopTracks ? 'Show Top 5' : 'Show Top 10'}</span>
                    {showAllTopTracks ? (
                      <ChevronUp className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" />
                    )}
                  </button>
                )}
              </div>

              <div className="glass-panel rounded-2xl overflow-hidden border border-white/[0.06]">
                {selection.toolbarFor(displayedTopTracks)}
              <table className="w-full text-left border-collapse">
                  <tbody className="divide-y divide-white/[0.03]">
                    {displayedTopTracks.map((track, idx) => (
                      <TrackRow
                        {...selection.rowProps(track, displayedTopTracks)}
                        key={track.id}
                        track={track}
                        index={idx}
                        displayIndex={idx + 1}
                        onPlay={(t) => {
                          const playable = popularTracks.filter((tr) => tr.available !== false);
                          playTrack(t, playable.length > 0 ? playable : [t]);
                        }}
                        isPlaying={currentTrack?.id === track.id}
                        user={user}
                        onEditTags={onEditTags}
                        onGoToAlbum={onGoToAlbum}
                        onGoToArtist={onGoToArtist}
                        onAddToPlaylist={onAddToPlaylist}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Section 2: Discography with Tabs & View Switcher */}
          {fullAlbums.length + singlesAndEPs.length > 0 && <div className="space-y-6">
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 px-1">
              <h2 className="text-xl font-bold text-white tracking-tight">
                Discography
              </h2>

              <div className="flex items-center gap-3 w-full sm:w-auto justify-between sm:justify-end">
                {/* Category Filter Tabs */}
                <div className="flex items-center bg-white/[0.04] p-1 rounded-xl border border-white/[0.08] text-xs">
                  <button
                    onClick={() => setDiscographyTab('all')}
                    className={`px-3 py-1.5 rounded-lg font-medium transition-all ${
                      discographyTab === 'all'
                        ? 'bg-accent/20 text-accent shadow-sm'
                        : 'text-surface-400 hover:text-white'
                    }`}
                  >
                    All ({fullAlbums.length + singlesAndEPs.length})
                  </button>
                  {fullAlbums.length > 0 && (
                    <button
                      onClick={() => setDiscographyTab('albums')}
                      className={`px-3 py-1.5 rounded-lg font-medium transition-all ${
                        discographyTab === 'albums'
                          ? 'bg-accent/20 text-accent shadow-sm'
                          : 'text-surface-400 hover:text-white'
                      }`}
                    >
                      Albums ({fullAlbums.length})
                    </button>
                  )}
                  {singlesAndEPs.length > 0 && (
                    <button
                      onClick={() => setDiscographyTab('singles')}
                      className={`px-3 py-1.5 rounded-lg font-medium transition-all ${
                        discographyTab === 'singles'
                          ? 'bg-accent/20 text-accent shadow-sm'
                          : 'text-surface-400 hover:text-white'
                      }`}
                    >
                      Singles & EPs ({singlesAndEPs.length})
                    </button>
                  )}

                </div>

                {/* View Mode Toggle (Grid vs List) */}
                <div className="flex items-center bg-white/[0.04] p-1 rounded-xl border border-white/[0.08]">
                  <button
                    onClick={() => setViewMode('grid')}
                    className={`p-1.5 rounded-lg transition-all ${
                      viewMode === 'grid'
                        ? 'bg-white/[0.1] text-white shadow-sm'
                        : 'text-surface-500 hover:text-surface-300'
                    }`}
                    title="Grid view"
                  >
                    <LayoutGrid className="w-3.5 h-3.5" />
                  </button>
                  <button
                    onClick={() => setViewMode('list')}
                    className={`p-1.5 rounded-lg transition-all ${
                      viewMode === 'list'
                        ? 'bg-white/[0.1] text-white shadow-sm'
                        : 'text-surface-500 hover:text-surface-300'
                    }`}
                    title="List view"
                  >
                    <List className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>

            {/* Discography Content: Grid View or List View */}
            {filteredReleases.length === 0 ? (
              <div className="glass-panel p-8 text-center rounded-2xl border border-white/[0.06] text-surface-400">
                <p className="text-sm">No releases in this category</p>
              </div>
            ) : viewMode === 'grid' ? (
              <div className="album-grid album-grid--discography">
                {filteredReleases.map(releaseCard)}
              </div>
            ) : (
              <div className="space-y-6">
                {filteredReleases.map((group) => (
                  <div key={group.id} className="space-y-2.5">
                    <div className="flex items-center justify-between px-1">
                      <div className="flex items-center gap-3">
                        <Disc className="w-4 h-4 text-accent" />
                        <div>
                          <h3 className="text-base font-bold text-white tracking-tight">
                            {group.title}
                          </h3>
                          {group.artist && group.artist.toLowerCase() !== displayName.toLowerCase() && (
                            <p className="text-xs text-surface-400">
                              by {group.artist}
                            </p>
                          )}
                        </div>
                        {group.year && (
                          <span className="text-xs text-surface-500 font-mono">
                            ({group.year})
                          </span>
                        )}
                        <span className="text-xs text-surface-500">
                          · {group.tracks.length}{' '}
                          {group.tracks.length === 1 ? 'track' : 'tracks'}
                        </span>
                      </div>
                      {group.album_id && (
                        <button
                          onClick={() =>
                            onGoToAlbum?.({
                              id: group.album_id,
                              title: group.title,
                              artist: group.artist || displayName,
                              artist_id: group.artist_id || artistDbId,
                              cover_path: group.cover_path,
                            })
                          }
                          className="text-xs text-accent hover:text-accent-hover font-semibold transition-colors"
                        >
                          View Album
                        </button>
                      )}
                    </div>

                    <div className="glass-panel rounded-2xl overflow-hidden border border-white/[0.06]">
                      {selection.toolbarFor(group.tracks)}
                      <table className="w-full text-left border-collapse">
                        <tbody className="divide-y divide-white/[0.03]">
                          {(() => {
                            const { discs, isMultiDisc } = groupTracksByDisc(group.tracks);
                            const playGroupTrack = (t) => {
                              const playable = group.tracks.filter((tr) => tr.available !== false);
                              playTrack(t, playable.length > 0 ? playable : [t]);
                            };
                            if (!isMultiDisc) {
                              return group.tracks.map((track, idx) => (
                                <TrackRow
                                  {...selection.rowProps(track, group.tracks)}
                                  key={track.id}
                                  track={track}
                                  index={idx}
                                  onPlay={playGroupTrack}
                                  isPlaying={currentTrack?.id === track.id}
                                  user={user}
                                  onEditTags={onEditTags}
                                  onGoToAlbum={onGoToAlbum}
                                  onGoToArtist={onGoToArtist}
                                  onAddToPlaylist={onAddToPlaylist}
                                />
                              ));
                            }
                            return discs.map((disc) => (
                              <Fragment key={`${group.id}-disc-${disc.discNumber}`}>
                                <tr className="disc-header-row bg-white/[0.025] border-y border-white/[0.06]">
                                  <td colSpan={8} className="px-3 sm:px-4 py-2">
                                    <div className="flex items-center gap-2 text-xs font-bold text-white">
                                      <Disc className="w-3.5 h-3.5 text-accent shrink-0" />
                                      <span>Disc {disc.discNumber}</span>
                                      {disc.subtitle && (
                                        <span className="text-surface-400 font-medium truncate">— {disc.subtitle}</span>
                                      )}
                                    </div>
                                  </td>
                                </tr>
                                {disc.tracks.map((track, discIdx) => (
                                  <TrackRow
                                    {...selection.rowProps(track, group.tracks)}
                                    key={track.id}
                                    track={track}
                                    index={discIdx}
                                    onPlay={playGroupTrack}
                                    isPlaying={currentTrack?.id === track.id}
                                    user={user}
                                    onEditTags={onEditTags}
                                    onGoToAlbum={onGoToAlbum}
                                    onGoToArtist={onGoToArtist}
                                    onAddToPlaylist={onAddToPlaylist}
                                  />
                                ))}
                              </Fragment>
                            ));
                          })()}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>}
          {appearsOn.length > 0 && (
            <section aria-label="Appears On" className="space-y-4">
              <h2 className="text-xl font-bold text-white tracking-tight px-1">Appears On</h2>
              <div className="album-grid album-grid--discography">{appearsOn.map(releaseCard)}</div>
            </section>
          )}
        </div>
      )}

      {showPortraitModal && heroImage && (
        <CoverModal
          coverPath={heroImage}
          title={displayName}
          onClose={() => setShowPortraitModal(false)}
        />
      )}
    </div>
  );
}

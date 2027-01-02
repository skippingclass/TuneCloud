import { useState, useEffect, useRef, useMemo } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Search,
  Menu,
  X,
  Disc,
  Users,
  Music2,
  Play,
  ArrowRight,
  Loader2,
} from 'lucide-react';
import { api } from '../../api.js';
import { getCachedArtistImage, loadArtistImageCache } from '../../utils/artistImages.js';
import { saveRecentSearch } from '../../utils/search.js';
import { hasOpenDialog } from '../../hooks/useDialog.js';

function formatDuration(sec) {
  if (!sec || sec <= 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export function Header({
  canGoBack,
  onBack,
  canGoForward,
  onForward,
  searchQuery,
  onSearchChange,
  onSubmitSearch,
  onSelectAlbum,
  onSelectArtist,
  onPlayTrack,
  onOpenSidebar,
  currentView,
  currentViewTitle,
}) {
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [isFocused, setIsFocused] = useState(false);
  const [activeIdx, setActiveIdx] = useState(-1);
  const isFocusedRef = useRef(false);
  const inputRef = useRef(null);
  const [results, setResults] = useState({ tracks: [], albums: [], artists: [] });
  const [loading, setLoading] = useState(false);
  const [searchError, setSearchError] = useState(false);
  const [retry, setRetry] = useState(0);
  const searchContainerRef = useRef(null);
  const requestIdRef = useRef(0);
  const abortRef = useRef(null);

  const isSearchView = currentView === 'search';

  const closeAndBlur = () => {
    setIsFocused(false);
    isFocusedRef.current = false;
    setDropdownOpen(false);
    setActiveIdx(-1);
    inputRef.current?.blur();
  };

  useEffect(() => {
    if (isSearchView) return undefined;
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
  }, [isSearchView]);

  // Close dropdown on outside click or touch
  useEffect(() => {
    const handlePointerDown = (e) => {
      if (searchContainerRef.current && !searchContainerRef.current.contains(e.target)) {
        setIsFocused(false);
        isFocusedRef.current = false;
        setDropdownOpen(false);
        setActiveIdx(-1);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
    };
  }, []);

  // When view changes, immediately close dropdown and blur
  useEffect(() => {
    closeAndBlur();
  }, [currentView]);

  // Debounced search query fetching (strictly bound to user typing)
  useEffect(() => {
    const reqId = ++requestIdRef.current;
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }

    setSearchError(false);
    setActiveIdx(-1);
    const q = (searchQuery || '').trim();
    if (!q || isSearchView) {
      setResults({ tracks: [], albums: [], artists: [] });
      setDropdownOpen(false);
      setLoading(false);
      return;
    }

    setLoading(true);
    const timer = setTimeout(() => {
      const controller = new AbortController();
      abortRef.current = controller;

      api
        .search(q, { signal: controller.signal })
        .then((data) => {
          if (reqId !== requestIdRef.current || controller.signal.aborted) return;
          setResults({
            tracks: data?.tracks?.slice(0, 4) || [],
            albums: data?.albums?.slice(0, 3) || [],
            artists: data?.artists?.slice(0, 3) || [],
          });
          // ONLY open dropdown if input is currently focused by user
          if (isFocusedRef.current) {
            setDropdownOpen(true);
          }
        })
        .catch((err) => {
          if (
            err?.name === 'AbortError' ||
            reqId !== requestIdRef.current ||
            controller.signal.aborted
          ) {
            return;
          }
          setResults({ tracks: [], albums: [], artists: [] });
          setSearchError(true);
          setDropdownOpen(false);
        })
        .finally(() => {
          if (reqId === requestIdRef.current && !controller.signal.aborted) {
            setLoading(false);
          }
        });
    }, 180);

    return () => {
      clearTimeout(timer);
      if (abortRef.current) {
        abortRef.current.abort();
        abortRef.current = null;
      }
    };
  }, [searchQuery, isSearchView, retry]);

  const flatItems = useMemo(() => {
    const list = [];
    results.artists.forEach((artist) => list.push({ type: 'artist', item: artist }));
    results.albums.forEach((album) => list.push({ type: 'album', item: album }));
    results.tracks.forEach((track) => list.push({ type: 'track', item: track }));
    if ((searchQuery || '').trim()) {
      list.push({ type: 'all', item: (searchQuery || '').trim() });
    }
    return list;
  }, [results, searchQuery]);

  const artistImageCache = useMemo(
    () => (dropdownOpen ? loadArtistImageCache() : {}),
    [dropdownOpen, results.artists],
  );

  const activateEntry = (entry) => {
    closeAndBlur();
    if (!entry) return;
    if (entry.type === 'artist') {
      saveRecentSearch({ type: 'artist', item: entry.item });
      onSelectArtist?.({ id: entry.item.id, name: entry.item.name });
    } else if (entry.type === 'album') {
      saveRecentSearch({ type: 'album', item: entry.item });
      onSelectAlbum?.(entry.item);
    } else if (entry.type === 'track') {
      saveRecentSearch({ type: 'track', item: entry.item });
      onPlayTrack?.(entry.item);
    } else if (entry.type === 'all') {
      onSubmitSearch?.(entry.item);
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === 'ArrowDown' && dropdownOpen && flatItems.length > 0) {
      e.preventDefault();
      setActiveIdx((prev) => (prev + 1) % flatItems.length);
      return;
    }
    if (e.key === 'ArrowUp' && dropdownOpen && flatItems.length > 0) {
      e.preventDefault();
      setActiveIdx((prev) => (prev <= 0 ? flatItems.length - 1 : prev - 1));
      return;
    }
    if (e.key === 'Enter') {
      if (dropdownOpen && activeIdx >= 0 && flatItems[activeIdx]) {
        e.preventDefault();
        activateEntry(flatItems[activeIdx]);
        return;
      }
      const q = (searchQuery || '').trim();
      if (q) {
        closeAndBlur();
        onSubmitSearch?.(q);
      }
    } else if (e.key === 'Escape') {
      closeAndBlur();
    }
  };

  const handleClear = () => {
    requestIdRef.current += 1;
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    setLoading(false);
    closeAndBlur();
    onSearchChange?.('');
    setResults({ tracks: [], albums: [], artists: [] });
  };

  const hasAnyResults =
    results.tracks.length > 0 || results.albums.length > 0 || results.artists.length > 0;

  let itemCursor = 0;

  return (
    <header className="h-16 px-4 sm:px-6 glass-panel border-b border-white/[0.06] flex items-center justify-between gap-4 shrink-0 select-none z-30">
      {/* Left: Mobile menu toggle + Navigation history */}
      <div className="flex items-center gap-2">
        <button
          onClick={onOpenSidebar}
          className="lg:hidden p-2 rounded-xl text-surface-400 hover:text-white hover:bg-white/[0.06] transition-colors"
          title="Open Menu"
        >
          <Menu className="w-5 h-5" />
        </button>

        <div className="flex items-center gap-1">
          <button
            onClick={onBack}
            disabled={!canGoBack}
            className={`p-2 rounded-xl transition-all ${
              canGoBack
                ? 'text-surface-300 hover:text-white hover:bg-white/[0.06]'
                : 'text-surface-600 opacity-40 cursor-default'
            }`}
            title="Go Back"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <button
            onClick={onForward}
            disabled={!canGoForward}
            className={`p-2 rounded-xl transition-all ${
              canGoForward
                ? 'text-surface-300 hover:text-white hover:bg-white/[0.06]'
                : 'text-surface-600 opacity-40 cursor-default'
            }`}
            title="Go Forward"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>

        {currentViewTitle && (
          <div className="hidden sm:flex items-center gap-2 pl-3 border-l border-white/[0.08]">
            <h2 className="text-sm font-semibold text-surface-200">
              {currentViewTitle}
            </h2>
          </div>
        )}
      </div>

      {/* Center / Right: Global Quick Search Bar (hidden on dedicated Search page) */}
      {!isSearchView && (
        <div ref={searchContainerRef} className="flex-1 max-w-md relative">
          <div className="relative flex items-center">
            {loading ? (
              <Loader2 className="w-4 h-4 text-accent absolute z-10 left-3.5 animate-spin pointer-events-none" />
            ) : (
              <Search className="global-search-icon w-4 h-4 absolute left-3.5 pointer-events-none" />
            )}
            <input
              ref={inputRef}
              aria-label="Search your music"
              type="text"
              value={searchQuery || ''}
              onChange={(e) => onSearchChange?.(e.target.value)}
              onFocus={() => {
                setIsFocused(true);
                isFocusedRef.current = true;
                if ((searchQuery || '').trim() && !loading && !searchError) {
                  setDropdownOpen(true);
                }
              }}
              onBlur={() => {
                setIsFocused(false);
                isFocusedRef.current = false;
              }}
              onKeyDown={handleKeyDown}
              placeholder="Search your music"
              className="glass-input w-full pl-9 pr-9 py-1.5 text-xs sm:text-sm bg-white/[0.025]"
            />
            {searchQuery ? (
              <button
                onClick={handleClear}
                className="p-1 rounded-full text-surface-500 hover:text-white absolute right-2.5 transition-colors"
                title="Clear search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            ) : (
              !isFocused && (
                <kbd className="hidden sm:inline-flex items-center justify-center absolute right-2.5 px-1.5 h-5 rounded-md border border-white/[0.1] bg-white/[0.04] text-[10px] font-mono text-surface-500 pointer-events-none">
                  /
                </kbd>
              )
            )}
          </div>

          {searchError && (
            <div
              role="status"
              className="absolute right-0 top-full mt-1 flex items-center gap-2 text-[11px] text-surface-500"
            >
              <span>Search unavailable</span>
              <button
                onClick={() => setRetry((value) => value + 1)}
                className="hover:text-surface-200"
                aria-label="Retry quick search"
              >
                Retry
              </button>
            </div>
          )}

          {/* Dropdown Results Popover */}
          {dropdownOpen && (
            <div
              onMouseDown={(e) => e.preventDefault()}
              className="absolute top-full left-0 right-0 sm:-left-12 sm:-right-12 mt-2 glass-panel rounded-2xl shadow-glass-lg border border-white/[0.1] backdrop-blur-2xl overflow-hidden z-50 animate-fade-in max-h-[75vh] flex flex-col"
            >
              <div className="p-2 space-y-3 overflow-y-auto flex-1">
                {!hasAnyResults && !loading && !searchError && (
                  <div className="py-6 text-center text-xs text-surface-500">
                    No matching results for &ldquo;{searchQuery}&rdquo;
                  </div>
                )}

                {/* Top Artists */}
                {results.artists.length > 0 && (
                  <div>
                    <span className="text-[10px] font-bold tracking-wider text-surface-500 uppercase px-2 mb-1 block">
                      Artists
                    </span>
                    <div className="space-y-0.5">
                      {results.artists.map((artist) => {
                        const idx = itemCursor++;
                        const isActive = idx === activeIdx;
                        const portrait = getCachedArtistImage(artist.name, artistImageCache);
                        return (
                          <div
                            key={artist.id || artist.name}
                            onMouseEnter={() => setActiveIdx(idx)}
                            onClick={() => activateEntry({ type: 'artist', item: artist })}
                            className={`flex items-center gap-3 p-2 rounded-xl cursor-pointer transition-colors group ${
                              isActive ? 'bg-white/[0.08]' : 'hover:bg-white/[0.06]'
                            }`}
                          >
                            <div className="w-8 h-8 rounded-full overflow-hidden bg-surface-800 flex items-center justify-center ring-1 ring-white/[0.08] text-surface-400 group-hover:text-accent transition-colors shrink-0">
                              {portrait ? (
                                <img
                                  src={portrait}
                                  alt=""
                                  className="w-full h-full object-cover"
                                />
                              ) : (
                                <Users className="w-4 h-4" />
                              )}
                            </div>
                            <div className="min-w-0 flex-1">
                              <p className="text-xs font-semibold text-white truncate group-hover:text-accent transition-colors">
                                {artist.name}
                              </p>
                              <p className="text-[10px] text-surface-500">Artist</p>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Albums */}
                {results.albums.length > 0 && (
                  <div>
                    <span className="text-[10px] font-bold tracking-wider text-surface-500 uppercase px-2 mb-1 block">
                      Albums
                    </span>
                    <div className="space-y-0.5">
                      {results.albums.map((album) => {
                        const idx = itemCursor++;
                        const isActive = idx === activeIdx;
                        return (
                          <div
                            key={album.id}
                            onMouseEnter={() => setActiveIdx(idx)}
                            onClick={() => activateEntry({ type: 'album', item: album })}
                            className={`flex items-center gap-3 p-2 rounded-xl cursor-pointer transition-colors group ${
                              isActive ? 'bg-white/[0.08]' : 'hover:bg-white/[0.06]'
                            }`}
                          >
                            <div className="w-9 h-9 rounded-lg overflow-hidden bg-surface-900 shrink-0 ring-1 ring-white/[0.08]">
                              {album.cover_path ? (
                                <img
                                  src={api.coverUrl(album.cover_path)}
                                  alt=""
                                  className="w-full h-full object-cover"
                                />
                              ) : (
                                <div className="w-full h-full flex items-center justify-center">
                                  <Disc className="w-4 h-4 text-surface-500" />
                                </div>
                              )}
                            </div>
                            <div className="min-w-0 flex-1">
                              <p className="text-xs font-semibold text-white truncate group-hover:text-accent transition-colors">
                                {album.title}
                              </p>
                              <p className="text-[10px] text-surface-400 truncate">
                                {album.artist} {album.year ? `· ${album.year}` : ''}
                              </p>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Tracks */}
                {results.tracks.length > 0 && (
                  <div>
                    <span className="text-[10px] font-bold tracking-wider text-surface-500 uppercase px-2 mb-1 block">
                      Songs
                    </span>
                    <div className="space-y-0.5">
                      {results.tracks.map((track) => {
                        const idx = itemCursor++;
                        const isActive = idx === activeIdx;
                        return (
                          <div
                            key={track.id}
                            onMouseEnter={() => setActiveIdx(idx)}
                            onClick={() => activateEntry({ type: 'track', item: track })}
                            className={`flex items-center justify-between gap-3 p-2 rounded-xl cursor-pointer transition-colors group ${
                              isActive ? 'bg-white/[0.08]' : 'hover:bg-white/[0.06]'
                            }`}
                          >
                            <div className="flex items-center gap-3 min-w-0 flex-1">
                              <div className="w-8 h-8 rounded-lg overflow-hidden bg-surface-900 shrink-0 ring-1 ring-white/[0.08] relative">
                                {track.cover_path ? (
                                  <img
                                    src={api.coverUrl(track.cover_path)}
                                    alt=""
                                    className="w-full h-full object-cover"
                                  />
                                ) : (
                                  <div className="w-full h-full flex items-center justify-center">
                                    <Music2 className="w-3.5 h-3.5 text-surface-500" />
                                  </div>
                                )}
                                <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity">
                                  <Play className="w-3 h-3 fill-white text-white ml-0.5" />
                                </div>
                              </div>
                              <div className="min-w-0 flex-1">
                                <p className="text-xs font-semibold text-white truncate group-hover:text-accent transition-colors">
                                  {track.title || track.file_name}
                                </p>
                                <p className="text-[10px] text-surface-400 truncate">
                                  {track.artist || 'Unknown'}
                                </p>
                              </div>
                            </div>
                            <span className="text-[10px] text-surface-500 font-mono shrink-0">
                              {formatDuration(track.duration)}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Bottom Footer: See all results */}
              {(() => {
                const footerIdx = itemCursor++;
                const isActive = footerIdx === activeIdx;
                return (
                  <div
                    onMouseEnter={() => setActiveIdx(footerIdx)}
                    onClick={() => activateEntry({ type: 'all', item: (searchQuery || '').trim() })}
                    className={`p-2.5 border-t border-white/[0.06] flex items-center justify-between cursor-pointer transition-colors group ${
                      isActive ? 'bg-accent/15' : 'bg-white/[0.03] hover:bg-accent/15'
                    }`}
                  >
                    <span className="text-xs font-medium text-surface-300 group-hover:text-white">
                      See all results for &ldquo;{searchQuery}&rdquo;
                    </span>
                    <div className="flex items-center gap-1 text-accent text-xs font-semibold">
                      <span>Enter</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </div>
                  </div>
                );
              })()}
            </div>
          )}
        </div>
      )}
    </header>
  );
}

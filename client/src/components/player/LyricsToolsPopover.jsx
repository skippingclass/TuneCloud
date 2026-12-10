import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Loader2,
  Minus,
  Plus,
  RotateCcw,
  Search,
  Upload,
} from 'lucide-react';
import { api } from '../../api.js';

const SOURCE_NAMES = {
  local: 'Local file',
  embedded: 'Embedded tag',
  spicy_lyrics: 'Spicy Lyrics',
  'lrc.red': 'lrc.red',
  amll: 'AMLL',
  unison: 'Unison',
  netease: 'NetEase',
  kugou: 'KuGou',
  qqmusic: 'QQ Music',
  lrclib: 'LRCLIB',
  imported: 'Imported',
};

function formatDurationSec(sec) {
  const s = Math.round(Number(sec) || 0);
  if (s <= 0) return '';
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${mins}:${String(rem).padStart(2, '0')}`;
}

function formatOffsetLabel(ms) {
  const n = Math.round(Number(ms) || 0);
  if (n === 0) return '0 ms';
  return `${n > 0 ? '+' : '−'}${Math.abs(n)} ms`;
}

function inspectImportDraft(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return null;
  if (/<(?:[\w-]+:)?tt\b/i.test(trimmed)) {
    const pCount = (trimmed.match(/<(?:[\w-]+:)?p\b/gi) || []).length;
    return { format: 'TTML', lines: pCount };
  }
  const lrcLines = trimmed.split(/\r?\n/).filter((l) => /^\s*\[\d+:\d{2}/.test(l)).length;
  if (lrcLines > 0) {
    const hasWords = /<\d+:\d{2}/.test(trimmed);
    return { format: hasWords ? 'Enhanced LRC' : 'Synced LRC', lines: lrcLines };
  }
  const plainLines = trimmed.split(/\r?\n/).filter((l) => l.trim()).length;
  return { format: 'Plain text', lines: plainLines };
}

export function LyricsToolsPopover({
  open,
  initialTab = 'sync',
  onClose,
  track,
  lyricsData,
  onLiveOffset,
  anchorRef,
}) {
  const [tab, setTab] = useState(initialTab);
  const [queryTitle, setQueryTitle] = useState('');
  const [queryArtist, setQueryArtist] = useState('');
  const [candidates, setCandidates] = useState([]);
  const [searching, setSearching] = useState(false);
  const [searchedTrackId, setSearchedTrackId] = useState(null);
  const [selectingKey, setSelectingKey] = useState(null);
  const [searchError, setSearchError] = useState(null);

  const [importText, setImportText] = useState('');
  const [importFileName, setImportFileName] = useState('');
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState(null);
  const [dragOver, setDragOver] = useState(false);

  const [resetting, setResetting] = useState(false);
  const [offsetSaving, setOffsetSaving] = useState(false);
  const [offsetError, setOffsetError] = useState(null);

  const popoverRef = useRef(null);
  const fileInputRef = useRef(null);
  const offsetTimerRef = useRef(null);
  const pendingOffsetSaveRef = useRef(null);
  const searchAbortRef = useRef(null);
  const mountedRef = useRef(true);
  const currentTrackIdRef = useRef(track?.id);
  currentTrackIdRef.current = track?.id;

  const flushPendingOffsetSave = () => {
    if (offsetTimerRef.current) {
      clearTimeout(offsetTimerRef.current);
      offsetTimerRef.current = null;
    }
    const pending = pendingOffsetSaveRef.current;
    if (pending) {
      pendingOffsetSaveRef.current = null;
      api.lyricsSetOffset(pending.trackId, pending.offsetMs).catch(() => {});
    }
  };

  const offsetMs = Number(lyricsData?.offsetMs || 0) || 0;
  const hasLoadedLyrics = Boolean(lyricsData && !lyricsData.notFound);

  // Sync tab when opened with a specific initialTab
  useEffect(() => {
    if (open) setTab(initialTab || 'sync');
  }, [open, initialTab]);

  // Reset per-track draft state when track changes
  useEffect(() => {
    flushPendingOffsetSave();
    searchAbortRef.current?.abort();
    searchAbortRef.current = null;
    setSearching(false);
    setSelectingKey(null);
    setImporting(false);
    setResetting(false);
    setOffsetSaving(false);
    setQueryTitle(track?.title || track?.file_name || track?.fileName || '');
    setQueryArtist(track?.artist || '');
    setCandidates([]);
    setSearchedTrackId(null);
    setSearchError(null);
    setImportText('');
    setImportFileName('');
    setImportError(null);
    setOffsetError(null);
  }, [track?.id]);

  // Flush pending debounced offset save & abort in-flight search on unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      flushPendingOffsetSave();
      searchAbortRef.current?.abort();
      searchAbortRef.current = null;
    };
  }, []);

  // Outside click & Escape dismiss (capture phase so Escape doesn't close LyricsModal)
  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (e) => {
      if (popoverRef.current?.contains(e.target)) return;
      if (anchorRef?.current?.contains(e.target)) return;
      onClose();
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, onClose, anchorRef]);

  const runCandidateSearch = async (titleOverride, artistOverride) => {
    if (!track?.id) return;
    const targetTrackId = track.id;
    searchAbortRef.current?.abort();
    const controller = new AbortController();
    searchAbortRef.current = controller;
    setSearching(true);
    setSearchError(null);
    try {
      const params = { id: targetTrackId };
      const t = (titleOverride ?? queryTitle).trim();
      const a = (artistOverride ?? queryArtist).trim();
      if (t) params.title = t;
      if (a) params.artist = a;
      const res = await api.lyricsCandidates(params, { signal: controller.signal });
      if (controller.signal.aborted || !mountedRef.current || currentTrackIdRef.current !== targetTrackId) return;
      setCandidates(Array.isArray(res?.candidates) ? res.candidates : []);
      setSearchedTrackId(targetTrackId);
    } catch (err) {
      if (!controller.signal.aborted && err?.name !== 'AbortError' && mountedRef.current && currentTrackIdRef.current === targetTrackId) {
        setSearchedTrackId(targetTrackId);
        setSearchError('Could not search lyric providers.');
      }
    } finally {
      if (searchAbortRef.current === controller) {
        searchAbortRef.current = null;
        if (mountedRef.current) setSearching(false);
      }
    }
  };

  // Auto-run search once when opening Match tab for a track
  useEffect(() => {
    if (open && tab === 'match' && track?.id && searchedTrackId !== track.id) {
      runCandidateSearch(track?.title || track?.file_name || track?.fileName || '', track?.artist || '');
    }
  }, [open, tab, track?.id, searchedTrackId]);

  if (!open || !track) return null;

  const scheduleOffsetSave = (nextMs) => {
    const clamped = Math.max(-2000, Math.min(2000, Math.round(nextMs)));
    const targetTrackId = track.id;
    onLiveOffset?.(clamped);
    setOffsetError(null);
    clearTimeout(offsetTimerRef.current);
    offsetTimerRef.current = null;
    if (!hasLoadedLyrics) {
      pendingOffsetSaveRef.current = null;
      return;
    }
    pendingOffsetSaveRef.current = { trackId: targetTrackId, offsetMs: clamped };
    offsetTimerRef.current = setTimeout(async () => {
      offsetTimerRef.current = null;
      const toSave = pendingOffsetSaveRef.current;
      pendingOffsetSaveRef.current = null;
      if (!toSave) return;
      if (mountedRef.current && currentTrackIdRef.current === toSave.trackId) setOffsetSaving(true);
      try {
        await api.lyricsSetOffset(toSave.trackId, toSave.offsetMs);
      } catch {
        if (mountedRef.current && currentTrackIdRef.current === toSave.trackId) {
          setOffsetError('Could not save timing offset.');
        }
      } finally {
        if (mountedRef.current && currentTrackIdRef.current === toSave.trackId) setOffsetSaving(false);
      }
    }, 350);
  };

  const handleSelectCandidate = async (cand) => {
    const key = `${cand.providerId}:${cand.id}`;
    if (selectingKey) return;
    const targetTrackId = track.id;
    setSelectingKey(key);
    setSearchError(null);
    try {
      await api.lyricsSelectMatch(targetTrackId, cand.providerId, cand.id);
      if (mountedRef.current && currentTrackIdRef.current === targetTrackId) onClose();
    } catch {
      if (mountedRef.current && currentTrackIdRef.current === targetTrackId) {
        setSearchError(`Could not load lyrics from ${cand.sourceName || cand.providerId}.`);
      }
    } finally {
      if (mountedRef.current && currentTrackIdRef.current === targetTrackId) setSelectingKey(null);
    }
  };

  const handleResetOverride = async () => {
    if (resetting) return;
    const targetTrackId = track.id;
    clearTimeout(offsetTimerRef.current);
    offsetTimerRef.current = null;
    pendingOffsetSaveRef.current = null;
    setResetting(true);
    try {
      await api.lyricsResetOverride(targetTrackId);
      if (mountedRef.current && currentTrackIdRef.current === targetTrackId) onClose();
    } catch {
      if (mountedRef.current && currentTrackIdRef.current === targetTrackId) {
        setOffsetError('Could not reset lyrics.');
      }
    } finally {
      if (mountedRef.current && currentTrackIdRef.current === targetTrackId) setResetting(false);
    }
  };

  const readFileIntoDraft = (file) => {
    if (!file) return;
    if (file.size > 512 * 1024) {
      setImportError('File is too large (max 512 KB).');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setImportText(String(reader.result || ''));
      setImportFileName(file.name || '');
      setImportError(null);
    };
    reader.onerror = () => setImportError('Could not read file.');
    reader.readAsText(file, 'utf-8');
  };

  const handleImportSubmit = async (e) => {
    e.preventDefault();
    if (importing || !importText.trim()) return;
    const targetTrackId = track.id;
    clearTimeout(offsetTimerRef.current);
    offsetTimerRef.current = null;
    pendingOffsetSaveRef.current = null;
    setImporting(true);
    setImportError(null);
    try {
      await api.lyricsImport(targetTrackId, importText, 0);
      if (mountedRef.current && currentTrackIdRef.current === targetTrackId) {
        setImportText('');
        setImportFileName('');
        onClose();
      }
    } catch (err) {
      if (mountedRef.current && currentTrackIdRef.current === targetTrackId) {
        setImportError(err?.message || 'Could not import lyrics.');
      }
    } finally {
      if (mountedRef.current && currentTrackIdRef.current === targetTrackId) setImporting(false);
    }
  };

  const draftInfo = inspectImportDraft(importText);
  const currentSourceName = SOURCE_NAMES[lyricsData?.source] || lyricsData?.source || 'None';
  const currentSyncBadge = !hasLoadedLyrics
    ? null
    : !lyricsData.synced
      ? 'Plain'
      : lyricsData.hasWordSync
        ? 'Word'
        : 'Line';

  return (
    <div
      ref={popoverRef}
      className="lyrics-tools-popover"
      role="dialog"
      aria-label="Lyrics options"
    >
      <div className="lyrics-tools-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'sync'}
          className={tab === 'sync' ? 'is-active' : ''}
          onClick={() => setTab('sync')}
        >
          Sync
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'match'}
          className={tab === 'match' ? 'is-active' : ''}
          onClick={() => setTab('match')}
        >
          Match
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'import'}
          className={tab === 'import' ? 'is-active' : ''}
          onClick={() => setTab('import')}
        >
          Import
        </button>
      </div>

      {tab === 'sync' && (
        <div className="lyrics-tools-pane">
          <div className="lyrics-tools-status-row">
            <div className="lyrics-tools-status-meta">
              <span className="lyrics-tools-source-name">
                {hasLoadedLyrics ? currentSourceName : 'No lyrics loaded'}
              </span>
              {currentSyncBadge && (
                <span className={`lyrics-tools-badge is-${currentSyncBadge.toLowerCase()}`}>
                  {currentSyncBadge}
                </span>
              )}
              {lyricsData?.manualOverride && (
                <span className="lyrics-tools-badge is-pinned">Pinned</span>
              )}
            </div>
            {lyricsData?.manualOverride && (
              <button
                type="button"
                className="lyrics-tools-link-btn"
                disabled={resetting}
                onClick={handleResetOverride}
              >
                {resetting ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />}
                Auto
              </button>
            )}
          </div>

          <div className="lyrics-tools-offset-block">
            <div className="lyrics-tools-offset-head">
              <span>Timing offset</span>
              <span className="lyrics-tools-offset-value">
                {offsetSaving && <Loader2 size={11} className="animate-spin" />}
                {formatOffsetLabel(offsetMs)}
              </span>
            </div>
            <div className="lyrics-tools-offset-controls">
              <button
                type="button"
                className="lyrics-tools-step-btn"
                disabled={!hasLoadedLyrics || !lyricsData?.synced || offsetMs <= -2000}
                onClick={() => scheduleOffsetSave(offsetMs - 50)}
                aria-label="Shift lyrics earlier by 50 ms"
                title="−50 ms"
              >
                <Minus size={13} />
              </button>
              <input
                type="range"
                className="lyrics-tools-slider"
                min={-2000}
                max={2000}
                step={50}
                value={Math.max(-2000, Math.min(2000, offsetMs))}
                disabled={!hasLoadedLyrics || !lyricsData?.synced}
                aria-label="Lyrics timing offset in milliseconds"
                onChange={(e) => scheduleOffsetSave(Number(e.target.value))}
              />
              <button
                type="button"
                className="lyrics-tools-step-btn"
                disabled={!hasLoadedLyrics || !lyricsData?.synced || offsetMs >= 2000}
                onClick={() => scheduleOffsetSave(offsetMs + 50)}
                aria-label="Delay lyrics by 50 ms"
                title="+50 ms"
              >
                <Plus size={13} />
              </button>
            </div>
            <div className="lyrics-tools-offset-foot">
              <span className="lyrics-tools-hint">Positive delays lyrics</span>
              {offsetMs !== 0 && (
                <button
                  type="button"
                  className="lyrics-tools-link-btn"
                  onClick={() => scheduleOffsetSave(0)}
                >
                  Reset
                </button>
              )}
            </div>
            {offsetError && <p className="lyrics-tools-error">{offsetError}</p>}
          </div>
        </div>
      )}

      {tab === 'match' && (
        <div className="lyrics-tools-pane">
          <form
            className="lyrics-tools-search-form"
            onSubmit={(e) => {
              e.preventDefault();
              runCandidateSearch();
            }}
          >
            <input
              type="text"
              value={queryTitle}
              onChange={(e) => setQueryTitle(e.target.value)}
              placeholder="Title"
              aria-label="Search title"
            />
            <input
              type="text"
              value={queryArtist}
              onChange={(e) => setQueryArtist(e.target.value)}
              placeholder="Artist"
              aria-label="Search artist"
            />
            <button
              type="submit"
              className="lyrics-tools-search-btn"
              disabled={searching || !queryTitle.trim()}
              aria-label="Search matches"
              title="Search"
            >
              {searching ? <Loader2 size={14} className="animate-spin" /> : <Search size={14} />}
            </button>
          </form>

          {searchError && <p className="lyrics-tools-error">{searchError}</p>}

          <div className="lyrics-tools-match-list">
            {searching && candidates.length === 0 ? (
              <div className="lyrics-tools-empty">
                <Loader2 size={16} className="animate-spin" />
                <span>Searching providers…</span>
              </div>
            ) : candidates.length === 0 ? (
              <div className="lyrics-tools-empty">
                <span>No matches found. Try adjusting title or artist.</span>
              </div>
            ) : (
              candidates.map((cand) => {
                const key = `${cand.providerId}:${cand.id}`;
                const isBusy = selectingKey === key;
                const durText = formatDurationSec(cand.durationSec);
                const syncLabel = cand.syncType === 'word'
                  ? 'Word'
                  : cand.syncType === 'line'
                    ? 'Line'
                    : cand.syncType === 'plain'
                      ? 'Plain'
                      : null;
                return (
                  <button
                    key={key}
                    type="button"
                    className="lyrics-tools-match-row"
                    disabled={Boolean(selectingKey)}
                    onClick={() => handleSelectCandidate(cand)}
                  >
                    <div className="lyrics-tools-match-main">
                      <span className="lyrics-tools-match-title">{cand.title || 'Untitled'}</span>
                      <span className="lyrics-tools-match-sub">
                        {cand.artist || 'Unknown artist'}
                        {durText ? ` · ${durText}` : ''}
                      </span>
                    </div>
                    <div className="lyrics-tools-match-tags">
                      <span className="lyrics-tools-provider-tag">{cand.sourceName || cand.providerId}</span>
                      {syncLabel && (
                        <span className={`lyrics-tools-badge is-${syncLabel.toLowerCase()}`}>
                          {syncLabel}
                        </span>
                      )}
                      {isBusy && <Loader2 size={12} className="animate-spin" />}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}

      {tab === 'import' && (
        <form className="lyrics-tools-pane" onSubmit={handleImportSubmit}>
          <input
            ref={fileInputRef}
            type="file"
            accept=".lrc,.ttml,.txt,.xml"
            style={{ display: 'none' }}
            onChange={(e) => {
              readFileIntoDraft(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            className={`lyrics-tools-dropzone ${dragOver ? 'is-drag-over' : ''}`}
            onClick={() => fileInputRef.current?.click()}
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              readFileIntoDraft(e.dataTransfer?.files?.[0]);
            }}
          >
            <Upload size={14} />
            <span>{importFileName || 'Choose .lrc or .ttml file'}</span>
          </button>

          <textarea
            className="lyrics-tools-textarea"
            rows={5}
            value={importText}
            onChange={(e) => {
              setImportText(e.target.value);
              setImportError(null);
            }}
            placeholder="Or paste .lrc, .ttml, or plain lyrics…"
            aria-label="Lyrics content"
          />

          {importError && <p className="lyrics-tools-error">{importError}</p>}

          <div className="lyrics-tools-import-foot">
            <span className="lyrics-tools-hint">
              {draftInfo
                ? `${draftInfo.format} · ${draftInfo.lines} ${draftInfo.lines === 1 ? 'line' : 'lines'}`
                : 'Supports TTML, LRC & plain'}
            </span>
            <button
              type="submit"
              className="lyrics-tools-save-btn"
              disabled={importing || !importText.trim()}
            >
              {importing ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
              Save
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

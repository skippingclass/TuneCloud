import { useEffect, useState } from 'react';
import { AlertCircle, ArrowDown, ArrowUp, Check, GripVertical, Loader2, RotateCcw, Trash2 } from 'lucide-react';
import { api } from '../../api.js';

const SOURCE_META = {
  local: {
    name: 'Local files',
    description: '.ttml, .lrc, and .txt files placed next to your audio files.',
  },
  embedded: {
    name: 'Embedded tags',
    description: 'Synced and plain lyrics stored inside audio file metadata.',
  },
  spicy_lyrics: {
    name: 'Spicy Lyrics API',
    description: 'Syllable & community syncs, Apple Music, and Spotify hierarchy.',
  },
  'lrc.red': {
    name: 'lrc.red',
    description: 'Apple Music TTML syllable-timed and enhanced LRC catalogue.',
  },
  amll: {
    name: 'AMLL TTML DB',
    description: 'Open community Apple Music-style TTML syllable lyrics.',
  },
  unison: {
    name: 'Unison',
    description: 'Community-curated TTML syllable and line-timed lyrics.',
  },
  netease: {
    name: 'NetEase Cloud Music',
    description: 'Large catalogue with YRC word-level timing and LRC fallback.',
  },
  kugou: {
    name: 'KuGou Music',
    description: 'KRC syllable-level timing and LRC catalogue.',
  },
  qqmusic: {
    name: 'QQ Music',
    description: 'QRC word-level timing and LRC catalogue.',
  },
  lrclib: {
    name: 'LRCLIB',
    description: 'Open community synced and plain lyrics database.',
  },
};

const DEFAULT_ORDER = [
  { id: 'local', enabled: true },
  { id: 'embedded', enabled: true },
  { id: 'spicy_lyrics', enabled: true },
  { id: 'lrc.red', enabled: true },
  { id: 'amll', enabled: true },
  { id: 'unison', enabled: true },
  { id: 'netease', enabled: true },
  { id: 'kugou', enabled: true },
  { id: 'qqmusic', enabled: true },
  { id: 'lrclib', enabled: true },
];

export function LyricsSourcesSettings({ user }) {
  const [sources, setSources] = useState(null);
  const [isDefault, setIsDefault] = useState(true);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [dragIndex, setDragIndex] = useState(null);
  const [dragOverIndex, setDragOverIndex] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    api.lyricsSettings({ signal: controller.signal })
      .then((res) => {
        if (controller.signal.aborted) return;
        setSources(Array.isArray(res?.sources) ? res.sources : DEFAULT_ORDER.map((s) => ({ ...s, configured: true })));
        setIsDefault(res?.isDefault !== false);
        setError(null);
      })
      .catch((err) => {
        if (!controller.signal.aborted && err?.name !== 'AbortError') {
          setError('Could not load lyrics source preferences.');
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, []);

  const persist = async (nextSources) => {
    const previous = sources;
    const prevDefault = isDefault;
    setSources(nextSources);
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const payload = nextSources.map(({ id, enabled }) => ({ id, enabled }));
      const updated = await api.saveLyricsSettings(payload);
      if (Array.isArray(updated?.sources)) setSources(updated.sources);
      setIsDefault(Boolean(updated?.isDefault));
    } catch {
      setSources(previous);
      setIsDefault(prevDefault);
      setError('Failed to save lyrics source settings.');
    } finally {
      setSaving(false);
    }
  };

  const toggleSource = (index) => {
    if (!sources || saving) return;
    const next = sources.map((item, i) => (i === index ? { ...item, enabled: !item.enabled } : item));
    persist(next);
  };

  const moveSource = (fromIndex, toIndex) => {
    if (!sources || saving) return;
    if (toIndex < 0 || toIndex >= sources.length || fromIndex === toIndex) return;
    const next = [...sources];
    const [moved] = next.splice(fromIndex, 1);
    next.splice(toIndex, 0, moved);
    persist(next);
  };

  const resetDefaults = () => {
    if (!sources || saving) return;
    const configuredMap = new Map(sources.map((s) => [s.id, s.configured]));
    const next = DEFAULT_ORDER.map((s) => ({ ...s, configured: configuredMap.get(s.id) !== false }));
    persist(next);
  };

  const handleClearCache = async () => {
    if (clearing) return;
    setClearing(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.clearLyricsCache();
      const count = Number(res?.cleared || 0);
      setNotice(count > 0 ? `Cleared ${count} cached ${count === 1 ? 'track' : 'tracks'}.` : 'Lyrics cache is already empty.');
    } catch {
      setError('Could not clear lyrics cache.');
    } finally {
      setClearing(false);
    }
  };

  const allDisabled = Array.isArray(sources) && sources.every((s) => !s.enabled);

  return (
    <section className="settings-card" aria-labelledby="lyrics-sources-heading">
      <header className="settings-card-header">
        <div>
          <h2 id="lyrics-sources-heading">Lyrics sources</h2>
          <p>Choose which providers TuneCloud checks and set their priority order.</p>
        </div>
        {saving && <Loader2 size={14} className="settings-card-icon animate-spin" aria-label="Saving" />}
      </header>

      {loading ? (
        <p className="settings-muted"><Loader2 size={14} className="animate-spin" />Loading sources…</p>
      ) : error && !sources ? (
        <p className="settings-message is-error" role="alert"><AlertCircle size={15} /><span>{error}</span></p>
      ) : (
        <>
          {error && <p className="settings-message is-error" role="alert"><AlertCircle size={15} /><span>{error}</span></p>}
          {notice && <p className="settings-message is-success" role="status"><Check size={15} /><span>{notice}</span></p>}
          {allDisabled && (
            <p className="settings-message is-warning" role="status">
              <AlertCircle size={15} /><span>All lyrics sources are disabled. Enable at least one to fetch lyrics.</span>
            </p>
          )}

          <ol className="lyrics-sources-list">
            {(sources || []).map((item, index) => {
              const meta = SOURCE_META[item.id] || { name: item.id, description: '' };
              const isDragging = dragIndex === index;
              const isDragOver = dragOverIndex === index && dragIndex !== null && dragIndex !== index;
              return (
                <li
                  key={item.id}
                  className={`lyrics-source-item ${!item.enabled ? 'is-disabled' : ''} ${isDragging ? 'is-dragging' : ''} ${isDragOver ? 'is-drag-over' : ''}`}
                  draggable={!saving}
                  onDragStart={(e) => {
                    setDragIndex(index);
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', item.id);
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    if (dragOverIndex !== index) setDragOverIndex(index);
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget) && dragOverIndex === index) {
                      setDragOverIndex(null);
                    }
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    const from = dragIndex;
                    setDragIndex(null);
                    setDragOverIndex(null);
                    if (from !== null && from !== index) moveSource(from, index);
                  }}
                  onDragEnd={() => {
                    setDragIndex(null);
                    setDragOverIndex(null);
                  }}
                >
                  <span className="lyrics-source-grip" aria-hidden="true" title="Drag to reorder">
                    <GripVertical size={14} />
                  </span>
                  <span className="lyrics-source-rank" aria-hidden="true">{index + 1}</span>
                  <div className="lyrics-source-copy">
                    <div className="lyrics-source-title-row">
                      <span className="settings-option-title">{meta.name}</span>
                      {item.configured === false && (
                        <span className="lyrics-source-badge">Not configured</span>
                      )}
                    </div>
                    <span className="settings-option-description">{meta.description}</span>
                  </div>
                  <div className="lyrics-source-controls">
                    <div className="lyrics-source-move">
                      <button
                        type="button"
                        className="settings-icon-button"
                        disabled={saving || index === 0}
                        onClick={() => moveSource(index, index - 1)}
                        aria-label={`Move ${meta.name} up`}
                        title="Move up"
                      >
                        <ArrowUp size={14} />
                      </button>
                      <button
                        type="button"
                        className="settings-icon-button"
                        disabled={saving || index === sources.length - 1}
                        onClick={() => moveSource(index, index + 1)}
                        aria-label={`Move ${meta.name} down`}
                        title="Move down"
                      >
                        <ArrowDown size={14} />
                      </button>
                    </div>
                    <label className="settings-switch" aria-label={`Enable ${meta.name}`}>
                      <input
                        type="checkbox"
                        checked={item.enabled}
                        disabled={saving}
                        onChange={() => toggleSource(index)}
                      />
                      <span />
                    </label>
                  </div>
                </li>
              );
            })}
          </ol>

          <div className="lyrics-sources-footer">
            {user?.is_admin && (
              <button
                type="button"
                className="settings-text-button"
                disabled={clearing}
                onClick={handleClearCache}
              >
                {clearing ? <Loader2 size={12} className="animate-spin" /> : <Trash2 size={12} />}
                Clear cached lyrics
              </button>
            )}
            {!isDefault && (
              <button
                type="button"
                className="settings-text-button"
                disabled={saving}
                onClick={resetDefaults}
                style={{ marginLeft: 'auto' }}
              >
                <RotateCcw size={12} />Reset order
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}

import { useEffect, useState } from 'react';
import { Check, Loader2, Trash2 } from 'lucide-react';
import { api } from '../../api.js';
import {
  AUDIO_BITRATE_OPTIONS,
  AUDIO_FORMAT_OPTIONS,
  AUDIO_QUALITY_MODES,
  clampBitrateForFormat,
  detectBrowserAudioFormat,
  formatBytesCompact,
  onAudioQualityChanged,
  readAudioQuality,
  saveAudioQuality,
} from '../../utils/audioQuality.js';

export function AudioQualitySettings({ user }) {
  const [quality, setQuality] = useState(() => readAudioQuality());
  const [capabilities, setCapabilities] = useState(null);
  const [loading, setLoading] = useState(true);
  const [cacheStats, setCacheStats] = useState(null);
  const [clearing, setClearing] = useState(false);
  const [notice, setNotice] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    api.streamCapabilities({ signal: controller.signal })
      .then((caps) => {
        if (!controller.signal.aborted) setCapabilities(caps);
      })
      .catch(() => {
        if (!controller.signal.aborted) setCapabilities({ enabled: false });
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!user?.is_admin || !capabilities?.cacheEnabled) return undefined;
    const controller = new AbortController();
    api.streamCacheStats({ signal: controller.signal })
      .then((stats) => {
        if (!controller.signal.aborted) setCacheStats(stats);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [user?.is_admin, capabilities?.cacheEnabled]);

  useEffect(() => onAudioQualityChanged((next) => setQuality(next)), []);

  const enabled = capabilities?.enabled === true;
  const supportedFormats = Array.isArray(capabilities?.formats) && capabilities.formats.length > 0
    ? capabilities.formats
    : ['opus', 'aac', 'mp3'];
  const autoFormat = detectBrowserAudioFormat(supportedFormats);
  const activeFormat = quality.format === 'auto' || !supportedFormats.includes(quality.format)
    ? autoFormat
    : quality.format;
  const effectiveBitrate = clampBitrateForFormat(quality.bitrate, activeFormat);

  const updateQuality = (patch) => {
    const merged = { ...quality, ...patch };
    const nextResolvedFormat = merged.format === 'auto' || !supportedFormats.includes(merged.format)
      ? autoFormat
      : merged.format;
    merged.bitrate = clampBitrateForFormat(merged.bitrate, nextResolvedFormat);
    const next = saveAudioQuality(merged);
    setQuality(next);
    setNotice(null);
  };

  const handleClearCache = async () => {
    if (clearing) return;
    setClearing(true);
    setNotice(null);
    try {
      const res = await api.clearStreamCache();
      const clearedFiles = Number(res?.clearedFiles || 0);
      const clearedBytes = Number(res?.clearedBytes || 0);
      setCacheStats((prev) => (prev ? { ...prev, files: 0, bytes: 0 } : prev));
      setNotice(
        clearedFiles > 0
          ? `Cleared ${clearedFiles} cached ${clearedFiles === 1 ? 'file' : 'files'} (${formatBytesCompact(clearedBytes)}).`
          : 'Transcode cache is already empty.',
      );
    } catch {
      setNotice('Could not clear transcode cache.');
    } finally {
      setClearing(false);
    }
  };

  const badgeText = !enabled || quality.mode === 'original'
    ? 'Original'
    : `${activeFormat.toUpperCase()} ${effectiveBitrate}k`;

  const visibleBitrates = activeFormat === 'opus'
    ? AUDIO_BITRATE_OPTIONS.filter((b) => b >= 64 && b <= 256)
    : AUDIO_BITRATE_OPTIONS.filter((b) => b >= 96 && b <= 320);

  return (
    <section className="settings-card" aria-labelledby="audio-quality-heading">
      <header className="settings-card-header">
        <div>
          <h2 id="audio-quality-heading">Audio quality</h2>
          <p>Stored on this device. Leave on Original for bit-perfect streaming.</p>
        </div>
        <span className="settings-current-theme">{badgeText}</span>
      </header>

      {loading ? (
        <p className="settings-message" role="status">
          <Loader2 size={14} className="animate-spin" />
          Checking server capabilities…
        </p>
      ) : !enabled ? (
        <p className="settings-message" role="status">
          On-the-fly transcoding is not available on this server. Tracks stream in their original format.
        </p>
      ) : (
        <>
          <div className="appearance-group">
            <h3 className="appearance-group-label">Playback mode</h3>
            <div className="audio-quality-modes" role="radiogroup" aria-label="Playback mode">
              {AUDIO_QUALITY_MODES.map((item) => {
                const selected = quality.mode === item.id;
                const desc = item.id === 'transcode'
                  ? `${activeFormat.toUpperCase()} · ${effectiveBitrate} kbps`
                  : item.description;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    className={`audio-quality-preset ${selected ? 'is-selected' : ''}`}
                    onClick={() => updateQuality({ mode: item.id })}
                  >
                    <span className="audio-quality-preset-top">
                      <strong>{item.label}</strong>
                      {selected && <Check size={13} />}
                    </span>
                    <small>{desc}</small>
                  </button>
                );
              })}
            </div>
          </div>

          {quality.mode === 'transcode' && (
            <>
              <div className="appearance-group">
                <div className="appearance-slider-header">
                  <h3 className="appearance-group-label">Codec</h3>
                  <div className="appearance-preset-chips">
                    {AUDIO_FORMAT_OPTIONS.filter((opt) => opt.id === 'auto' || supportedFormats.includes(opt.id)).map((opt) => {
                      const label = opt.id === 'auto' ? `Auto (${autoFormat.toUpperCase()})` : opt.label;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          className={`appearance-chip ${quality.format === opt.id ? 'is-active' : ''}`}
                          onClick={() => updateQuality({ format: opt.id })}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              <div className="appearance-group">
                <div className="appearance-slider-header">
                  <h3 className="appearance-group-label">Max bitrate</h3>
                  <div className="appearance-preset-chips">
                    {visibleBitrates.map((kbps) => (
                      <button
                        key={kbps}
                        type="button"
                        className={`appearance-chip ${effectiveBitrate === kbps ? 'is-active' : ''}`}
                        onClick={() => updateQuality({ bitrate: kbps })}
                      >
                        {kbps}k
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <p className="audio-quality-note">
                Lossy tracks already at or below the max bitrate stream unmodified.
              </p>
            </>
          )}

          {notice && (
            <p className="settings-message" role="status">{notice}</p>
          )}

          {user?.is_admin && capabilities?.cacheEnabled && (
            <div className="lyrics-sources-footer">
              <span className="audio-quality-cache-stat">
                Cache: {cacheStats ? `${formatBytesCompact(cacheStats.bytes)} / ${formatBytesCompact(cacheStats.maxBytes)}` : 'Ready'}
              </span>
              <button
                type="button"
                className="settings-text-button"
                disabled={clearing}
                onClick={handleClearCache}
              >
                {clearing ? <Loader2 size={12} className="animate-spin" /> : <Trash2 size={12} />}
                Clear transcode cache
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

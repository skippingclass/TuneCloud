import { useLibraryScan } from '../hooks/useLibraryScan.js';
import { Check, ChevronDown, Disc3, ExternalLink, Loader2, RefreshCw, RotateCcw } from 'lucide-react';
import { LastfmSettings } from '../components/common/LastfmSettings.jsx';
import { PwaSettings } from '../components/common/PwaSettings.jsx';
import { APPEARANCE_DEFAULTS, useTheme } from '../context/ThemeContext.jsx';

const RADIUS_PRESETS = [
  { label: 'Sharp', value: 0 },
  { label: 'Subtle', value: 8 },
  { label: 'Rounded', value: 16 },
  { label: 'Soft', value: 26 },
];

function sliderProgress(value, min, max) {
  return `${Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100))}%`;
}

export function SettingsView({ user, onScanComplete }) {
  const {
    theme,
    setTheme,
    themes,
    coverRadius,
    setCoverRadius,
    animatedCovers,
    setAnimatedCovers,
    dynamicBackground,
    setDynamicBackground,
    bgSpeed,
    setBgSpeed,
    bgIntensity,
    setBgIntensity,
    lyricsBlur,
    setLyricsBlur,
    lyricsGlow,
    setLyricsGlow,
    resetAppearance,
  } = useTheme();
  const { scanning, progress, connectionLost, startScan } = useLibraryScan(onScanComplete);
  const total = progress?.toProcess || progress?.total || 0;
  const percentage = progress?.phase === 'processing' && total > 0 ? Math.round((progress.processed || 0) / total * 100)
    : progress?.phase === 'covers' && progress.coversTotal > 0 ? Math.round((progress.coversExtracted || 0) / progress.coversTotal * 100) : null;

  const activeThemeObj = themes.find(item => item.id === theme) || themes[0];
  const isCustomAppearance =
    coverRadius !== APPEARANCE_DEFAULTS.coverRadius ||
    animatedCovers !== APPEARANCE_DEFAULTS.animatedCovers ||
    dynamicBackground !== APPEARANCE_DEFAULTS.dynamicBackground ||
    bgSpeed !== APPEARANCE_DEFAULTS.bgSpeed ||
    bgIntensity !== APPEARANCE_DEFAULTS.bgIntensity ||
    lyricsBlur !== APPEARANCE_DEFAULTS.lyricsBlur ||
    lyricsGlow !== APPEARANCE_DEFAULTS.lyricsGlow;

  return <div className="settings-page animate-fade-in">
    <header className="settings-page-heading"><h1>Settings</h1><p>Playback, appearance and your music library.</p></header>
    <div className="settings-layout">
      <LastfmSettings />
      <div className="settings-side">
        <section className="settings-card" aria-labelledby="appearance-heading">
          <header className="settings-card-header">
            <div><h2 id="appearance-heading">Appearance</h2><p>Theme, artwork corners, background glow and lyrics.</p></div>
            <span className="settings-current-theme">{activeThemeObj?.name}</span>
          </header>

          {/* Live visual preview */}
          <div
            className={`appearance-preview ${dynamicBackground ? 'is-dynamic' : ''} ${lyricsBlur ? 'has-blur' : ''} ${lyricsGlow ? 'has-glow' : ''}`}
            style={{
              '--preview-primary': activeThemeObj?.primary || '#ffffff',
              '--preview-secondary': activeThemeObj?.secondary || '#a1a1aa',
              '--preview-glow-opacity': Math.min(1, (bgIntensity / 100) * 0.65),
              '--preview-flow-dur': `${Math.max(4, Math.round(14 / Math.max(0.2, bgSpeed)))}s`,
            }}
            aria-hidden="true"
          >
            <div className="appearance-preview-ambience"><i /><i /></div>
            <div
              className={`appearance-preview-art ${animatedCovers ? 'is-animated' : ''}`}
              style={{ borderRadius: `${Math.round(coverRadius * 0.85)}px` }}
            >
              <Disc3 size={26} />
            </div>
            <div className="appearance-preview-lyrics">
              <span className="is-past">No, baby, I can’t be your man</span>
              <span className="is-active">Two RPs, I love medicine</span>
              <span className="is-next">Baby, I don’t wanna see you dead</span>
            </div>
          </div>

          <div className="appearance-group">
            <h3 className="appearance-group-label">Color theme</h3>
            <div className="settings-themes">{themes.map(item => <button key={item.id} type="button" className={`settings-theme ${theme === item.id ? 'is-selected' : ''}`} aria-pressed={theme === item.id} onClick={() => setTheme(item.id)}>
              <span className="settings-theme-swatch" style={{ background: `linear-gradient(135deg, ${item.primary}, ${item.secondary})` }} />
              <span>{item.name}</span>{theme === item.id && <Check size={14} />}
            </button>)}</div>
          </div>

          <div className="appearance-group">
            <h3 className="appearance-group-label">Artwork</h3>
            <div className="settings-slider-field">
              <div className="appearance-slider-header">
                <label htmlFor="cover-radius-slider">Corner radius</label>
                <div className="appearance-preset-chips">
                  {RADIUS_PRESETS.map(p => (
                    <button
                      key={p.value}
                      type="button"
                      className={`appearance-chip ${coverRadius === p.value ? 'is-active' : ''}`}
                      onClick={() => setCoverRadius(p.value)}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="settings-slider-row">
                <input
                  id="cover-radius-slider"
                  type="range"
                  className="settings-slider"
                  min={0}
                  max={32}
                  step={2}
                  value={coverRadius}
                  style={{ '--slider-progress': sliderProgress(coverRadius, 0, 32) }}
                  onChange={e => setCoverRadius(Number(e.target.value))}
                />
                <output htmlFor="cover-radius-slider">{coverRadius}px</output>
              </div>
            </div>

            <label className="settings-option">
              <span>
                <span className="settings-option-title">Animated album covers</span>
                <span className="settings-option-description">Fetch and play motion artwork on album pages and Now Playing.</span>
              </span>
              <span className="settings-switch">
                <input type="checkbox" checked={animatedCovers} onChange={e => setAnimatedCovers(e.target.checked)} />
                <span />
              </span>
            </label>
          </div>

          <div className="appearance-group">
            <h3 className="appearance-group-label">Now Playing &amp; Lyrics</h3>
            <label className="settings-option">
              <span>
                <span className="settings-option-title">Flowing player background</span>
                <span className="settings-option-description">Render live color-warped artwork ambience behind Now Playing and Lyrics.</span>
              </span>
              <span className="settings-switch">
                <input type="checkbox" checked={dynamicBackground} onChange={e => setDynamicBackground(e.target.checked)} />
                <span />
              </span>
            </label>

            {dynamicBackground && (
              <div className="appearance-subsliders">
                <div className="settings-slider-field">
                  <label htmlFor="bg-speed-slider">Background flow speed</label>
                  <div className="settings-slider-row">
                    <input
                      id="bg-speed-slider"
                      type="range"
                      className="settings-slider"
                      min={0.2}
                      max={2.5}
                      step={0.1}
                      value={bgSpeed}
                      style={{ '--slider-progress': sliderProgress(bgSpeed, 0.2, 2.5) }}
                      onChange={e => setBgSpeed(Number(e.target.value))}
                    />
                    <output htmlFor="bg-speed-slider">{bgSpeed.toFixed(1)}×</output>
                  </div>
                </div>
                <div className="settings-slider-field">
                  <label htmlFor="bg-intensity-slider">Background glow</label>
                  <div className="settings-slider-row">
                    <input
                      id="bg-intensity-slider"
                      type="range"
                      className="settings-slider"
                      min={40}
                      max={140}
                      step={5}
                      value={bgIntensity}
                      style={{ '--slider-progress': sliderProgress(bgIntensity, 40, 140) }}
                      onChange={e => setBgIntensity(Number(e.target.value))}
                    />
                    <output htmlFor="bg-intensity-slider">{bgIntensity}%</output>
                  </div>
                </div>
              </div>
            )}

            <label className="settings-option">
              <span>
                <span className="settings-option-title">Word-by-word bloom (lrc.red)</span>
                <span className="settings-option-description">Smooth word sweep on tracks with word-timed lyrics (off by default).</span>
              </span>
              <span className="settings-switch">
                <input type="checkbox" checked={lyricsGlow} onChange={e => setLyricsGlow(e.target.checked)} />
                <span />
              </span>
            </label>

            <label className="settings-option">
              <span>
                <span className="settings-option-title">Lyrics focus blur</span>
                <span className="settings-option-description">Gently blur distant inactive lines to keep focus on the active lyric.</span>
              </span>
              <span className="settings-switch">
                <input type="checkbox" checked={lyricsBlur} onChange={e => setLyricsBlur(e.target.checked)} />
                <span />
              </span>
            </label>

            {isCustomAppearance && (
              <div className="appearance-reset-row">
                <button type="button" className="settings-text-button" onClick={resetAppearance}>
                  <RotateCcw size={12} />Reset defaults
                </button>
              </div>
            )}
          </div>
        </section>
        <PwaSettings />
        {user?.is_admin && <section className="settings-card" aria-labelledby="library-settings-heading">
          <header className="settings-card-header"><div><h2 id="library-settings-heading">Music library</h2><p>Keep your collection up to date.</p></div><span className="settings-admin-label">Admin</span></header>
          {connectionLost && <p className="settings-message is-warning" role="status">Scan status unavailable. Reconnecting…</p>}
          {scanning && <div className="settings-scan-progress" role="status"><p><Loader2 size={14} className="animate-spin" />{progress?.phase === 'processing' ? `Reading tags: ${progress.processed || 0} / ${total}` : progress?.phase === 'covers' ? `Artwork: ${progress.coversExtracted || 0} / ${progress.coversTotal || 0}` : progress?.phase === 'cleaning' ? 'Updating library records…' : 'Looking for music…'}{percentage !== null && <span>{percentage}%</span>}</p><div><span style={{ width: `${percentage === null ? 100 : Math.min(100, percentage)}%` }} /></div></div>}
          <div className="settings-library-row"><div><h3>Find new music</h3><p>Scan new, moved and removed files.</p></div><button type="button" className="settings-button" disabled={!!scanning} onClick={() => startScan({ full: false })}><RefreshCw size={14} className={scanning === 'incremental' ? 'animate-spin' : ''} />{scanning === 'incremental' ? 'Scanning…' : 'Scan library'}</button></div>
          <details className="settings-advanced"><summary>Advanced<ChevronDown size={12} className="settings-advanced-arrow" /></summary><div className="settings-library-row"><div><h3>Full rescan</h3><p>Re-read every track’s tags and rebuild artwork.</p></div><button type="button" className="settings-button" disabled={!!scanning} onClick={() => startScan({ full: true, reextractCovers: true })}>{scanning === 'full' ? 'Rescanning…' : 'Rescan all'}</button></div></details>
        </section>}
      </div>
    </div>
    <footer className="settings-footer"><span>TuneCloud</span><a href="https://github.com/skippingclass/TuneCloud" target="_blank" rel="noreferrer">Source code<ExternalLink size={12} /></a><a href="https://github.com/skippingclass/TuneCloud/issues" target="_blank" rel="noreferrer">Report an issue<ExternalLink size={12} /></a></footer>
  </div>;
}

import { useLibraryScan } from '../hooks/useLibraryScan.js';
import { Check, ChevronDown, ExternalLink, Loader2, RefreshCw, RotateCcw } from 'lucide-react';
import { LastfmSettings } from '../components/common/LastfmSettings.jsx';
import { LyricsSourcesSettings } from '../components/common/LyricsSourcesSettings.jsx';
import { PwaSettings } from '../components/common/PwaSettings.jsx';
import { APPEARANCE_DEFAULTS, useTheme } from '../context/ThemeContext.jsx';
import { useOptionalPlayer } from '../context/PlayerContext.jsx';

const RADIUS_PRESETS = [
  { label: 'Sharp', value: 0 },
  { label: 'Subtle', value: 8 },
  { label: 'Rounded', value: 16 },
  { label: 'Soft', value: 26 },
];

const CROSSFADE_PRESETS = [
  { label: 'Gapless', value: 0 },
  { label: '3s', value: 3 },
  { label: '6s', value: 6 },
  { label: '10s', value: 10 },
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
  const player = useOptionalPlayer();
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
      <div className="settings-side">
        <LastfmSettings />
        <LyricsSourcesSettings user={user} />
      </div>
      <div className="settings-side">
        <section className="settings-card" aria-labelledby="appearance-heading">
          <header className="settings-card-header">
            <div><h2 id="appearance-heading">Appearance</h2><p>Theme, artwork corners, background glow and lyrics.</p></div>
            <span className="settings-current-theme">{activeThemeObj?.name}</span>
          </header>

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
                <span className="settings-option-title">Word-by-word bloom</span>
                <span className="settings-option-description">Smooth syllable &amp; word sweep on tracks with word-timed lyrics (Spicy Lyrics, lrc.red).</span>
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

            {player && (
              <div className="settings-slider-field" style={{ marginTop: '14px' }}>
                <div className="appearance-slider-header">
                  <label htmlFor="crossfade-slider">Track transitions</label>
                  <div className="appearance-preset-chips">
                    {CROSSFADE_PRESETS.map(p => (
                      <button
                        key={p.value}
                        type="button"
                        className={`appearance-chip ${player.crossfade === p.value ? 'is-active' : ''}`}
                        onClick={() => player.setCrossfade(p.value)}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="settings-slider-row">
                  <input
                    id="crossfade-slider"
                    type="range"
                    className="settings-slider"
                    min={0}
                    max={12}
                    step={1}
                    value={player.crossfade}
                    style={{ '--slider-progress': sliderProgress(player.crossfade, 0, 12) }}
                    onChange={e => player.setCrossfade(Number(e.target.value))}
                  />
                  <output htmlFor="crossfade-slider">{player.crossfade === 0 ? '0s' : `${player.crossfade}s`}</output>
                </div>
                <span className="settings-option-description">
                  {player.crossfade === 0
                    ? 'Preloads the next track for instant 0ms gapless playback.'
                    : `Equal-power ${player.crossfade}s crossfade between tracks.`}
                </span>
              </div>
            )}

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

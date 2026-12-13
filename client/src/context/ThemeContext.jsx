import { createContext, useContext, useState, useEffect, useCallback } from 'react';

export const THEMES = [
  { id: 'peach', name: 'Peach Sunset', primary: '#FFB7B2', secondary: '#FED6BC' },
  { id: 'cyan', name: 'Neon Cyan', primary: '#38bdf8', secondary: '#2dd4bf' },
  { id: 'emerald', name: 'Emerald Mint', primary: '#34d399', secondary: '#a3e635' },
  { id: 'monochrome', name: 'Monochrome Silver', primary: '#f8fafc', secondary: '#cbd5e1' },
  { id: 'oled', name: 'Midnight', primary: '#ffffff', secondary: '#a1a1aa' },
  { id: 'nord', name: 'Nordic Frost', primary: '#88c0d0', secondary: '#81a1c1' },
  { id: 'crimson', name: 'Crimson Velvet', primary: '#f43f5e', secondary: '#fb7185' },
  { id: 'amber', name: 'Tokyo Sunset', primary: '#f59e0b', secondary: '#fb923c' },
];

export const APPEARANCE_DEFAULTS = {
  coverRadius: 16,
  animatedCovers: true,
  dynamicBackground: true,
  bgSpeed: 1.0,
  bgIntensity: 90,
  lyricsBlur: true,
  lyricsGlow: true,
  lrcRedWordSync: false,
};

const THEME_KEY = 'tunecloud-theme';
const COVER_RADIUS_KEY = 'tunecloud-cover-radius';
const ANIMATED_COVERS_KEY = 'tunecloud-animated-covers';
const DYNAMIC_BG_KEY = 'tunecloud-dynamic-bg';
const BG_SPEED_KEY = 'tunecloud-bg-speed';
const BG_INTENSITY_KEY = 'tunecloud-bg-intensity';
const LYRICS_BLUR_KEY = 'tunecloud-lyrics-blur';
const LYRICS_GLOW_KEY = 'tunecloud-lyrics-glow';
const LRC_RED_WORD_SYNC_KEY = 'tunecloud-lrcred-word-sync';
const DEFAULT_THEME = 'oled';
const ThemeContext = createContext(null);

function readBoolPref(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (raw === 'true') return true;
    if (raw === 'false') return false;
  } catch {}
  return fallback;
}

function readNumPref(key, fallback, min, max, round = true) {
  try {
    const raw = localStorage.getItem(key);
    if (raw !== null) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed)) {
        const clamped = Math.max(min, Math.min(max, parsed));
        return round ? Math.round(clamped) : Math.round(clamped * 10) / 10;
      }
    }
  } catch {}
  return fallback;
}

export function ThemeProvider({ children }) {
  const [theme, setTheme] = useState(() => {
    try {
      const saved = localStorage.getItem(THEME_KEY);
      return THEMES.some((t) => t.id === saved) ? saved : DEFAULT_THEME;
    } catch {
      return DEFAULT_THEME;
    }
  });
  const [coverRadius, setCoverRadiusRaw] = useState(() =>
    readNumPref(COVER_RADIUS_KEY, APPEARANCE_DEFAULTS.coverRadius, 0, 32, true)
  );
  const [animatedCovers, setAnimatedCovers] = useState(() =>
    readBoolPref(ANIMATED_COVERS_KEY, APPEARANCE_DEFAULTS.animatedCovers)
  );
  const [dynamicBackground, setDynamicBackground] = useState(() =>
    readBoolPref(DYNAMIC_BG_KEY, APPEARANCE_DEFAULTS.dynamicBackground)
  );
  const [bgSpeed, setBgSpeedRaw] = useState(() =>
    readNumPref(BG_SPEED_KEY, APPEARANCE_DEFAULTS.bgSpeed, 0.2, 2.5, false)
  );
  const [bgIntensity, setBgIntensityRaw] = useState(() =>
    readNumPref(BG_INTENSITY_KEY, APPEARANCE_DEFAULTS.bgIntensity, 40, 140, true)
  );
  const [lyricsBlur, setLyricsBlur] = useState(() =>
    readBoolPref(LYRICS_BLUR_KEY, APPEARANCE_DEFAULTS.lyricsBlur)
  );
  const [lyricsGlow, setLyricsGlow] = useState(() =>
    readBoolPref(LYRICS_GLOW_KEY, APPEARANCE_DEFAULTS.lyricsGlow)
  );
  const [lrcRedWordSync, setLrcRedWordSync] = useState(() =>
    readBoolPref(LRC_RED_WORD_SYNC_KEY, APPEARANCE_DEFAULTS.lrcRedWordSync)
  );

  const setCoverRadius = useCallback((val) => {
    const n = Number(val);
    if (!Number.isFinite(n)) return;
    setCoverRadiusRaw(Math.max(0, Math.min(32, Math.round(n))));
  }, []);

  const setBgSpeed = useCallback((val) => {
    const n = Number(val);
    if (!Number.isFinite(n)) return;
    setBgSpeedRaw(Math.max(0.2, Math.min(2.5, Math.round(n * 10) / 10)));
  }, []);

  const setBgIntensity = useCallback((val) => {
    const n = Number(val);
    if (!Number.isFinite(n)) return;
    setBgIntensityRaw(Math.max(40, Math.min(140, Math.round(n))));
  }, []);

  const resetAppearance = useCallback(() => {
    setCoverRadiusRaw(APPEARANCE_DEFAULTS.coverRadius);
    setAnimatedCovers(APPEARANCE_DEFAULTS.animatedCovers);
    setDynamicBackground(APPEARANCE_DEFAULTS.dynamicBackground);
    setBgSpeedRaw(APPEARANCE_DEFAULTS.bgSpeed);
    setBgIntensityRaw(APPEARANCE_DEFAULTS.bgIntensity);
    setLyricsBlur(APPEARANCE_DEFAULTS.lyricsBlur);
    setLyricsGlow(APPEARANCE_DEFAULTS.lyricsGlow);
    setLrcRedWordSync(APPEARANCE_DEFAULTS.lrcRedWordSync);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {}

    const root = document.documentElement;
    root.classList.remove('theme-violet', 'theme-cyberpunk');
    THEMES.forEach((t) => root.classList.remove(`theme-${t.id}`));
    root.classList.add(`theme-${theme}`);
  }, [theme]);

  useEffect(() => {
    try {
      localStorage.setItem(COVER_RADIUS_KEY, String(coverRadius));
    } catch {}

    const root = document.documentElement;
    root.style.setProperty('--cover-radius', `${coverRadius}px`);
    root.style.setProperty('--cover-radius-lg', `${Math.round(coverRadius * 1.5)}px`);
    root.style.setProperty('--cover-radius-sm', `${Math.round(coverRadius * 0.45)}px`);
  }, [coverRadius]);

  useEffect(() => {
    try {
      localStorage.setItem(ANIMATED_COVERS_KEY, String(animatedCovers));
    } catch {}
  }, [animatedCovers]);

  useEffect(() => {
    try {
      localStorage.setItem(DYNAMIC_BG_KEY, String(dynamicBackground));
    } catch {}
  }, [dynamicBackground]);

  useEffect(() => {
    try {
      localStorage.setItem(BG_SPEED_KEY, String(bgSpeed));
    } catch {}
  }, [bgSpeed]);

  useEffect(() => {
    try {
      localStorage.setItem(BG_INTENSITY_KEY, String(bgIntensity));
    } catch {}
  }, [bgIntensity]);

  useEffect(() => {
    try {
      localStorage.setItem(LYRICS_BLUR_KEY, String(lyricsBlur));
    } catch {}
  }, [lyricsBlur]);

  useEffect(() => {
    try {
      localStorage.setItem(LYRICS_GLOW_KEY, String(lyricsGlow));
    } catch {}
  }, [lyricsGlow]);

  useEffect(() => {
    try {
      localStorage.setItem(LRC_RED_WORD_SYNC_KEY, String(lrcRedWordSync));
    } catch {}
  }, [lrcRedWordSync]);

  return (
    <ThemeContext.Provider
      value={{
        theme,
        setTheme,
        themes: THEMES,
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
        lrcRedWordSync,
        setLrcRedWordSync,
        resetAppearance,
      }}
    >
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used within ThemeProvider');
  return ctx;
}

export function useOptionalTheme() {
  return useContext(ThemeContext);
}

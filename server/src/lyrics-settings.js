import crypto from 'crypto';
import { query } from './db.js';
import { getSpicyLyricsApiKey } from './spicy-lyrics.js';

export const DEFAULT_LYRICS_SOURCES = Object.freeze([
  Object.freeze({ id: 'local', enabled: true }),
  Object.freeze({ id: 'embedded', enabled: true }),
  Object.freeze({ id: 'spicy_lyrics', enabled: true }),
  Object.freeze({ id: 'lrc.red', enabled: true }),
  Object.freeze({ id: 'amll', enabled: true }),
  Object.freeze({ id: 'unison', enabled: true }),
  Object.freeze({ id: 'netease', enabled: true }),
  Object.freeze({ id: 'kugou', enabled: true }),
  Object.freeze({ id: 'qqmusic', enabled: true }),
  Object.freeze({ id: 'lrclib', enabled: true }),
]);

const KNOWN_IDS = new Set(DEFAULT_LYRICS_SOURCES.map((s) => s.id));

export function normalizeLyricsSources(raw) {
  if (!Array.isArray(raw)) {
    return DEFAULT_LYRICS_SOURCES.map((s) => ({ ...s }));
  }
  const seen = new Set();
  const normalized = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const id = typeof entry.id === 'string' ? entry.id.trim() : '';
    if (!KNOWN_IDS.has(id) || seen.has(id)) continue;
    seen.add(id);
    normalized.push({ id, enabled: entry.enabled !== false });
  }
  for (const def of DEFAULT_LYRICS_SOURCES) {
    if (!seen.has(def.id)) {
      normalized.push({ ...def });
    }
  }
  return normalized;
}

export function isDefaultLyricsSources(sources) {
  if (!Array.isArray(sources) || sources.length !== DEFAULT_LYRICS_SOURCES.length) return false;
  return DEFAULT_LYRICS_SOURCES.every(
    (def, idx) => sources[idx]?.id === def.id && Boolean(sources[idx]?.enabled) === def.enabled
  );
}

export function lyricsPreferencesKey(sources) {
  if (isDefaultLyricsSources(sources)) return 'default';
  const enabled = sources.filter((s) => s.enabled).map((s) => s.id);
  return enabled.length > 0 ? enabled.join(',') : 'none';
}

export function effectiveLyricsCacheKey(baseKey, sources) {
  if (!baseKey) return null;
  const prefsKey = lyricsPreferencesKey(sources);
  if (prefsKey === 'default') return baseKey;
  return crypto.createHash('md5').update(`${baseKey}:${prefsKey}`).digest('hex');
}

export function isLyricsSourceConfigured(id) {
  if (id === 'spicy_lyrics') return Boolean(getSpicyLyricsApiKey());
  if (id === 'lrc.red') {
    const contact = (process.env.LRC_RED_CONTACT_EMAIL || '').trim();
    return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(contact);
  }
  return KNOWN_IDS.has(id);
}

export function decorateLyricsSettings(sources) {
  const normalized = normalizeLyricsSources(sources);
  return {
    sources: normalized.map((s) => ({
      id: s.id,
      enabled: Boolean(s.enabled),
      configured: isLyricsSourceConfigured(s.id),
    })),
    isDefault: isDefaultLyricsSources(normalized),
  };
}

export async function getUserLyricsSources(userId) {
  if (!userId) return DEFAULT_LYRICS_SOURCES.map((s) => ({ ...s }));
  try {
    const { rows } = await query('SELECT sources FROM user_lyrics_settings WHERE user_id = $1', [userId]);
    if (rows[0]?.sources) return normalizeLyricsSources(rows[0].sources);
  } catch {}
  return DEFAULT_LYRICS_SOURCES.map((s) => ({ ...s }));
}

export async function saveUserLyricsSources(userId, rawSources) {
  const normalized = normalizeLyricsSources(rawSources);
  await query(
    `INSERT INTO user_lyrics_settings (user_id, sources, updated_at)
     VALUES ($1, $2::jsonb, NOW())
     ON CONFLICT (user_id) DO UPDATE SET
       sources = EXCLUDED.sources,
       updated_at = NOW()`,
    [userId, JSON.stringify(normalized)]
  );
  return normalized;
}

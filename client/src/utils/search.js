export const RECENT_SEARCHES_KEY = 'tunecloud-recent-items';
const LEGACY_RECENT_SEARCHES_KEY = 'tunecloud-recent-searches';
export const MAX_RECENT_SEARCHES = 12;

export function normalizeQuery(value) {
  return String(value || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/['’`´]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function scoreMatch(candidateText, normQuery) {
  if (!normQuery) return 0;
  const normCandidate = normalizeQuery(candidateText);
  if (!normCandidate) return 0;
  if (normCandidate === normQuery) return 3;
  if (normCandidate.startsWith(normQuery)) return 2;
  if (normCandidate.includes(normQuery)) return 1;
  return 0;
}

/**
 * Picks the single strongest Top Result from search results.
 * Ranks exact > prefix > substring > fallback, with tie-breaking favoring Artist > Album > Track.
 */
export function pickTopResult(results, query) {
  if (!results) return null;
  const normQuery = normalizeQuery(query);
  const candidates = [];

  if (results.artists?.length > 0) {
    const artist = results.artists[0];
    candidates.push({
      type: 'artist',
      item: artist,
      score: scoreMatch(artist.name, normQuery),
      priority: 3,
    });
  }
  if (results.albums?.length > 0) {
    const album = results.albums[0];
    candidates.push({
      type: 'album',
      item: album,
      score: scoreMatch(album.title, normQuery),
      priority: 2,
    });
  }
  if (results.tracks?.length > 0) {
    const track = results.tracks[0];
    candidates.push({
      type: 'track',
      item: track,
      score: scoreMatch(track.title || track.file_name, normQuery),
      priority: 1,
    });
  }

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return b.priority - a.priority;
  });

  const best = candidates[0];
  return { type: best.type, item: best.item };
}

export function toRecentSearchEntry(input) {
  if (!input || typeof input !== 'object') return null;

  // Already normalized entry
  if (
    typeof input.key === 'string' &&
    ['track', 'album', 'artist'].includes(input.type) &&
    typeof input.title === 'string' &&
    input.title.trim()
  ) {
    return {
      key: input.key,
      type: input.type,
      id: input.id ?? null,
      title: input.title.trim(),
      subtitle: String(input.subtitle || '').trim(),
      cover_path: input.cover_path || null,
      album_id: input.album_id ?? null,
      artist_id: input.artist_id ?? null,
      duration: input.duration ?? null,
      format: input.format ?? null,
    };
  }

  const { type, item } = input;
  if (!item || typeof item !== 'object' || !['track', 'album', 'artist'].includes(type)) {
    return null;
  }

  if (type === 'artist') {
    const title = String(item.name || item.title || '').trim();
    if (!title) return null;
    const id = item.id ?? null;
    const key = `artist:${id != null ? id : normalizeQuery(title)}`;
    return {
      key,
      type: 'artist',
      id,
      title,
      subtitle: '',
      cover_path: null,
      album_id: null,
      artist_id: id,
      duration: null,
      format: null,
    };
  }

  if (type === 'album') {
    const title = String(item.title || '').trim();
    if (!title || item.id == null) return null;
    return {
      key: `album:${item.id}`,
      type: 'album',
      id: item.id,
      title,
      subtitle: String(item.artist || '').trim(),
      cover_path: item.cover_path || null,
      album_id: item.id,
      artist_id: item.artist_id ?? null,
      duration: item.duration ?? null,
      format: null,
    };
  }

  const title = String(item.title || item.file_name || '').trim();
  if (!title || item.id == null) return null;
  return {
    key: `track:${item.id}`,
    type: 'track',
    id: item.id,
    title,
    subtitle: String(item.artist || '').trim(),
    cover_path: item.cover_path || item.album_cover_path || null,
    album_id: item.album_id ?? null,
    artist_id: item.artist_id ?? null,
    duration: item.duration ?? null,
    format: item.format ?? null,
  };
}

export function loadRecentSearches() {
  try {
    const parsed = JSON.parse(localStorage.getItem(RECENT_SEARCHES_KEY));
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(toRecentSearchEntry)
      .filter(Boolean)
      .slice(0, MAX_RECENT_SEARCHES);
  } catch {
    return [];
  }
}

export function saveRecentSearch(input) {
  const entry = toRecentSearchEntry(input);
  const prev = loadRecentSearches();
  if (!entry) return prev;
  const targetKey = entry.key.toLowerCase();
  const next = [entry, ...prev.filter((item) => item.key.toLowerCase() !== targetKey)].slice(
    0,
    MAX_RECENT_SEARCHES,
  );
  try {
    localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(next));
  } catch {}
  return next;
}

export function removeRecentSearch(keyOrItem) {
  const rawKey = typeof keyOrItem === 'string' ? keyOrItem : keyOrItem?.key;
  const targetKey = String(rawKey || '').trim().toLowerCase();
  const next = loadRecentSearches().filter((item) => item.key.toLowerCase() !== targetKey);
  try {
    localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(next));
  } catch {}
  return next;
}

export function clearRecentSearches() {
  try {
    localStorage.removeItem(RECENT_SEARCHES_KEY);
    localStorage.removeItem(LEGACY_RECENT_SEARCHES_KEY);
  } catch {}
  return [];
}

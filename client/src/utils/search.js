export const RECENT_SEARCHES_KEY = 'tunecloud-recent-searches';
export const MAX_RECENT_SEARCHES = 8;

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

export function loadRecentSearches() {
  try {
    const parsed = JSON.parse(localStorage.getItem(RECENT_SEARCHES_KEY));
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) => String(item || '').trim())
      .filter(Boolean)
      .slice(0, MAX_RECENT_SEARCHES);
  } catch {
    return [];
  }
}

export function saveRecentSearch(query) {
  const clean = String(query || '').trim();
  if (clean.length < 2) return loadRecentSearches();
  const prev = loadRecentSearches();
  const lower = clean.toLowerCase();
  const next = [clean, ...prev.filter((item) => item.toLowerCase() !== lower)].slice(
    0,
    MAX_RECENT_SEARCHES,
  );
  try {
    localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(next));
  } catch {}
  return next;
}

export function removeRecentSearch(query) {
  const lower = String(query || '').trim().toLowerCase();
  const next = loadRecentSearches().filter((item) => item.toLowerCase() !== lower);
  try {
    localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(next));
  } catch {}
  return next;
}

export function clearRecentSearches() {
  try {
    localStorage.removeItem(RECENT_SEARCHES_KEY);
  } catch {}
  return [];
}

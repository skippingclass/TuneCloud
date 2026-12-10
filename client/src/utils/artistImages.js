export const ARTIST_IMG_CACHE_KEY = 'tunecloud-artist-images';

export function loadArtistImageCache() {
  try {
    const parsed = JSON.parse(localStorage.getItem(ARTIST_IMG_CACHE_KEY));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function saveArtistImageCache(cache) {
  try {
    localStorage.setItem(ARTIST_IMG_CACHE_KEY, JSON.stringify(cache));
  } catch {}
}

export function getCachedArtistImage(name, cache = null) {
  if (typeof name !== 'string' || !name) return null;
  const map = cache || loadArtistImageCache();
  if (!Object.hasOwn(map, name)) return null;
  const img = map[name];
  return typeof img === 'string' && img && img !== 'none' ? img : null;
}

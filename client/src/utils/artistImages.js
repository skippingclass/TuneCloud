export const ARTIST_IMG_CACHE_KEY = 'tunecloud-artist-images';

export function loadArtistImageCache() {
  try {
    return JSON.parse(localStorage.getItem(ARTIST_IMG_CACHE_KEY)) || {};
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
  if (!name) return null;
  const map = cache || loadArtistImageCache();
  const img = map[name];
  return img && img !== 'none' ? img : null;
}

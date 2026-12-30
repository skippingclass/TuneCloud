const BASE = '/api';

export const AUTH_EXPIRED_EVENT = 'tunecloud:auth-expired';

const authExpiredListeners = new Set();
const authChangedListeners = new Set();
const trackUpdatedListeners = new Set();
const lyricsSettingsListeners = new Set();
const trackLyricsListeners = new Set();
export function onAuthChanged(listener) {
  authChangedListeners.add(listener);
  return () => authChangedListeners.delete(listener);
}
export function onTrackUpdated(listener) {
  trackUpdatedListeners.add(listener);
  return () => trackUpdatedListeners.delete(listener);
}
export function onLyricsSettingsChanged(listener) {
  lyricsSettingsListeners.add(listener);
  return () => lyricsSettingsListeners.delete(listener);
}
export function onTrackLyricsChanged(listener) {
  trackLyricsListeners.add(listener);
  return () => trackLyricsListeners.delete(listener);
}
function emitLyricsSettingsChanged() {
  lyricsSettingsListeners.forEach((fn) => {
    try { fn(); } catch {}
  });
}
export function emitTrackLyricsChanged(trackId, payload = null) {
  trackLyricsListeners.forEach((fn) => {
    try { fn(trackId, payload); } catch {}
  });
}

export class ApiError extends Error {
  constructor(message, status, data = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

function readStoredTokenState() {
  try {
    if (typeof localStorage === 'undefined') return { available: false, value: null };
    return { available: true, value: localStorage.getItem('tunecloud-token') };
  } catch {
    return { available: false, value: null };
  }
}

function readStoredToken() {
  return readStoredTokenState().value;
}

let token = readStoredToken();

const boundStorageAdders = new WeakMap();
function ensureStorageListener() {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  if (boundStorageAdders.get(window) === window.addEventListener) return;
  boundStorageAdders.set(window, window.addEventListener);
  window.addEventListener('storage', (event) => {
    if (event.key !== 'tunecloud-token') return;
    const prev = token;
    const next = event.newValue || null;
    if (prev !== next) {
      if (!next) {
        emitAuthExpired({ reason: 'storage_logout', status: 401, message: 'Signed out in another tab' });
      } else {
        token = next;
        authChangedListeners.forEach((fn) => {
          try { fn(token); } catch {}
        });
      }
    } else if (!next && event.oldValue) {
      emitAuthExpired({ reason: 'storage_logout', status: 401, message: 'Signed out in another tab' });
    }
  });
}

ensureStorageListener();

export function setAuthToken(t) {
  ensureStorageListener();
  const prev = token;
  token = t || null;
  try {
    if (typeof localStorage !== 'undefined') {
      if (t) localStorage.setItem('tunecloud-token', t);
      else localStorage.removeItem('tunecloud-token');
    }
  } catch {}
  if (prev !== token) {
    authChangedListeners.forEach((fn) => {
      try { fn(token); } catch {}
    });
  }
}

export function getAuthToken() {
  ensureStorageListener();
  const stored = readStoredTokenState();
  if (stored.available) {
    token = stored.value || null;
  }
  return token;
}

export function onAuthExpired(listener) {
  ensureStorageListener();
  authExpiredListeners.add(listener);
  return () => {
    authExpiredListeners.delete(listener);
  };
}

function emitAuthExpired(detail) {
  setAuthToken(null);
  const eventPayload = { type: AUTH_EXPIRED_EVENT, detail };
  authExpiredListeners.forEach((fn) => {
    try {
      fn(eventPayload);
    } catch {}
  });
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    try {
      window.dispatchEvent(new CustomEvent(AUTH_EXPIRED_EVENT, { detail }));
    } catch {}
  }
}

function toQueryString(params) {
  const searchParams = new URLSearchParams();
  if (params && typeof params === 'object') {
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '') {
        searchParams.set(k, String(v));
      }
    });
  }
  return searchParams.toString();
}

async function fetchJson(url, opts = {}) {
  const { skipAuthExpire = false, ...fetchOpts } = opts;
  const hasBody = fetchOpts.body !== undefined && fetchOpts.body !== null;
  const headers = { ...fetchOpts.headers };
  if (hasBody) {
    headers['Content-Type'] = 'application/json';
  }
  const currentToken = getAuthToken();
  if (currentToken) {
    headers['Authorization'] = `Bearer ${currentToken}`;
  }

  const res = await fetch(`${BASE}${url}`, {
    ...fetchOpts,
    headers,
  });
  if (!res.ok) {
    let data = null;
    let msg = res.statusText || `HTTP ${res.status}`;
    try {
      data = await res.json();
      msg = data?.error || data?.message || msg;
    } catch {}

    const isLoginEndpoint = url === '/auth/login' || url.startsWith('/auth/login?');
    const isLogoutEndpoint = url === '/auth/logout' || url.startsWith('/auth/logout?');
    const storedAfter = readStoredTokenState();
    const tokenStillMatches = Boolean(currentToken)
      && getAuthToken() === currentToken
      && (!storedAfter.available || storedAfter.value === currentToken);
    if (res.status === 401 && tokenStillMatches && !isLoginEndpoint && !isLogoutEndpoint && !skipAuthExpire) {
      emitAuthExpired({ url, status: 401, message: msg });
    }

    throw new ApiError(msg, res.status, data);
  }
  if (res.status === 204 || res.status === 205) return {};
  const contentLength = res.headers?.get?.('content-length');
  if (contentLength === '0') return {};
  if (typeof res.text === 'function') {
    const text = await res.text();
    if (!text || !text.trim()) return {};
    try {
      return JSON.parse(text);
    } catch {
      throw new ApiError(`Invalid JSON response from ${url}`, res.status, null);
    }
  }
  try {
    return await res.json();
  } catch {
    throw new ApiError(`Invalid JSON response from ${url}`, res.status, null);
  }
}

export const api = {
  browse: (dir, opts) => fetchJson(`/browse/dirs?dir=${encodeURIComponent(dir || '')}`, opts),
  tree: (opts) => fetchJson('/browse/tree', opts),
  tracks: (params = {}, opts = {}) => {
    const qs = toQueryString(params);
    return fetchJson(`/tracks${qs ? `?${qs}` : ''}`, opts);
  },
  track: (id, opts) => fetchJson(`/tracks/${id}`, opts),
  albums: (params = {}, opts = {}) => {
    let fetchOpts = opts;
    let qs = '';
    if (params && typeof params === 'object') {
      if ('signal' in params || 'headers' in params) {
        fetchOpts = params;
      } else {
        qs = toQueryString(params);
      }
    }
    return fetchJson(`/albums${qs ? `?${qs}` : ''}`, fetchOpts);
  },
  album: (id, opts) => fetchJson(`/albums/${id}`, opts),
  artists: (params = {}, opts = {}) => {
    let fetchOpts = opts;
    let qs = '';
    if (params && typeof params === 'object') {
      if ('signal' in params || 'headers' in params) {
        fetchOpts = params;
      } else {
        qs = toQueryString(params);
      }
    }
    return fetchJson(`/artists${qs ? `?${qs}` : ''}`, fetchOpts);
  },
  artist: (id, opts) => fetchJson(`/artists/${id}`, opts),
  artistByName: (name, opts) => fetchJson(`/artists/by-name?name=${encodeURIComponent(name)}`, opts),
  search: (q, opts = {}) => fetchJson(`/search?q=${encodeURIComponent(q)}`, opts),
  streamUrl: (id, params = null) => {
    if (!params || typeof params !== 'object') return `${BASE}/stream/${id}`;
    const qs = new URLSearchParams();
    if (params.format) qs.set('format', String(params.format));
    if (params.bitrate) qs.set('bitrate', String(params.bitrate));
    if (params.t && Number(params.t) > 0) qs.set('t', Number(params.t).toFixed(2));
    const suffix = qs.toString();
    return suffix ? `${BASE}/stream/${id}?${suffix}` : `${BASE}/stream/${id}`;
  },
  streamCapabilities: (opts) => fetchJson('/stream/capabilities', opts),
  streamCacheStats: (opts) => fetchJson('/stream/cache', opts),
  clearStreamCache: () => fetchJson('/stream/cache', { method: 'DELETE' }),
  coverUrl: (path) => path ? (path.startsWith('/api/') ? path : `${BASE}${path}`) : null,
  albumMotionCover: (id, opts) => fetchJson(`/cover/album/${id}/motion`, opts),
  scan: ({ full = false, reextractCovers = false } = {}) =>
    fetchJson('/scan', { method: 'POST', body: JSON.stringify({ full, reextractCovers }) }),
  scanStatus: (opts) => fetchJson('/scan/status', opts),
  tagCapabilities: (opts) => fetchJson('/tags/capabilities', opts),
  tags: (id, opts) => fetchJson(`/tags/${id}`, opts),
  updateTags: async (id, data) => {
    const result = await fetchJson(`/tags/${id}`, { method: 'PUT', body: JSON.stringify(data) });
    trackUpdatedListeners.forEach(listener => listener(id));
    return result;
  },
  spotifyArtist: (name, opts) => fetchJson(`/spotify/artist?name=${encodeURIComponent(name)}`, opts),
  login: (username, password) =>
    fetchJson('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
      skipAuthExpire: true,
    }),
  logout: () =>
    fetchJson('/auth/logout', {
      method: 'POST',
      skipAuthExpire: true,
    }),
  register: (username, password) => fetchJson('/auth/register', { method: 'POST', body: JSON.stringify({ username, password }) }),
  me: (opts) => fetchJson('/auth/me', opts),
  adminUsers: (opts) => fetchJson('/auth/users', opts),
  adminChangePassword: (id, password) =>
    fetchJson(`/auth/users/${id}/password`, { method: 'PUT', body: JSON.stringify({ password }) }),
  adminToggleAdmin: (id, is_admin) =>
    fetchJson(`/auth/users/${id}/admin`, { method: 'PATCH', body: JSON.stringify({ is_admin }) }),
  adminDeleteUser: (id) =>
    fetchJson(`/auth/users/${id}`, { method: 'DELETE' }),
  favorites: (params = {}, opts = {}) => {
    let fetchOpts = opts;
    let qs = '';
    if (params && typeof params === 'object') {
      if ('signal' in params || 'headers' in params) {
        fetchOpts = params;
      } else {
        qs = toQueryString(params);
      }
    }
    return fetchJson(`/favorites${qs ? `?${qs}` : ''}`, fetchOpts);
  },
  favoriteIds: (opts) => fetchJson('/favorites/ids', opts),
  toggleFavoriteTrack: (id) => fetchJson(`/favorites/track/${id}`, { method: 'POST' }),
  toggleFavoriteAlbum: (id) => fetchJson(`/favorites/album/${id}`, { method: 'POST' }),
  toggleFavoriteArtist: (id) => fetchJson(`/favorites/artist/${id}`, { method: 'POST' }),
  genres: (opts) => fetchJson('/genres', opts),
  history: (params = {}, opts) => {
    const qs = toQueryString(params);
    return fetchJson(`/history${qs ? `?${qs}` : ''}`, opts);
  },
  scrobble: (id, eventId) => fetchJson(`/scrobble/${id}`, { method: 'POST', body: JSON.stringify({ eventId }) }),
  lastfm: (opts) => fetchJson('/lastfm', opts),
  lastfmSaveCredentials: (data) => fetchJson('/lastfm/credentials', { method: 'PUT', body: JSON.stringify(data) }),
  lastfmDeleteCredentials: () => fetchJson('/lastfm/credentials', { method: 'DELETE' }),
  lastfmConnect: () => fetchJson('/lastfm/connect', { method: 'POST' }),
  lastfmComplete: (data) => fetchJson('/lastfm/complete', { method: 'POST', body: JSON.stringify(data) }),
  lastfmDisconnect: () => fetchJson('/lastfm', { method: 'DELETE' }),
  lastfmSettings: (data) => fetchJson('/lastfm/settings', { method: 'PATCH', body: JSON.stringify(data) }),
  lastfmNowPlaying: (data) => fetchJson('/lastfm/now-playing', { method: 'POST', body: JSON.stringify(data) }),
  lastfmScrobble: (data) => fetchJson('/lastfm/scrobble', { method: 'POST', body: JSON.stringify(data) }),
  lastfmQueue: (offset = 0, opts) => fetchJson(`/lastfm/queue?offset=${encodeURIComponent(offset)}`, opts),
  lastfmRetry: () => fetchJson('/lastfm/retry', { method: 'POST' }),
  lastfmRules: (opts) => fetchJson('/lastfm/rules', opts),
  lastfmTrack: (id, opts) => fetchJson(`/lastfm/tracks/${id}`, opts),
  lastfmSaveTrack: (id, data) => fetchJson(`/lastfm/tracks/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  lastfmResetTrack: (id) => fetchJson(`/lastfm/tracks/${id}`, { method: 'DELETE' }),
  lastfmBlockArtist: (id, blocked) => fetchJson(`/lastfm/artists/${id}`, { method: 'PUT', body: JSON.stringify({ blocked }) }),
  lyrics: (params, opts) => {
    const qs = toQueryString(params);
    return fetchJson(`/lyrics${qs ? `?${qs}` : ''}`, opts);
  },
  lyricsCandidates: (params, opts) => {
    const qs = toQueryString(params);
    return fetchJson(`/lyrics/candidates${qs ? `?${qs}` : ''}`, opts);
  },
  lyricsSelectMatch: async (trackId, providerId, candidateId) => {
    const res = await fetchJson('/lyrics/select', {
      method: 'POST',
      body: JSON.stringify({ trackId, providerId, candidateId }),
    });
    emitTrackLyricsChanged(trackId, { response: res });
    return res;
  },
  lyricsImport: async (trackId, content, offsetMs) => {
    const payload = { trackId, content };
    if (offsetMs !== undefined && offsetMs !== null) payload.offsetMs = offsetMs;
    const res = await fetchJson('/lyrics/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    emitTrackLyricsChanged(trackId, { response: res });
    return res;
  },
  lyricsSetOffset: async (trackId, offsetMs) => {
    const res = await fetchJson('/lyrics/offset', {
      method: 'PUT',
      body: JSON.stringify({ trackId, offsetMs }),
    });
    emitTrackLyricsChanged(trackId, { offsetMs: res?.offsetMs ?? offsetMs });
    return res;
  },
  lyricsResetOverride: async (trackId) => {
    const res = await fetchJson(`/lyrics/override/${trackId}`, { method: 'DELETE' });
    emitTrackLyricsChanged(trackId, { reset: true });
    return res;
  },
  lyricsSettings: (opts) => fetchJson('/lyrics/settings', opts),
  saveLyricsSettings: async (sources) => {
    const res = await fetchJson('/lyrics/settings', { method: 'PUT', body: JSON.stringify({ sources }) });
    emitLyricsSettingsChanged();
    return res;
  },
  clearLyricsCache: async () => {
    const res = await fetchJson('/lyrics/cache', { method: 'DELETE' });
    emitLyricsSettingsChanged();
    return res;
  },
  playlists: (opts) => fetchJson('/playlists', opts),
  playlist: (id, opts) => fetchJson(`/playlists/${id}`, opts),
  createPlaylist: (data) => fetchJson('/playlists', { method: 'POST', body: JSON.stringify(data) }),
  updatePlaylist: (id, data) => fetchJson(`/playlists/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deletePlaylist: (id) => fetchJson(`/playlists/${id}`, { method: 'DELETE' }),
  addTracksToPlaylist: (id, trackIds) =>
    fetchJson(`/playlists/${id}/tracks`, {
      method: 'POST',
      body: JSON.stringify({ trackIds: Array.isArray(trackIds) ? trackIds : [trackIds] }),
    }),
  removeTrackFromPlaylist: (id, playlistTrackId) =>
    fetchJson(`/playlists/${id}/tracks/${playlistTrackId}`, { method: 'DELETE' }),
  reorderPlaylist: (id, playlistTrackIds) =>
    fetchJson(`/playlists/${id}/reorder`, {
      method: 'PUT',
      body: JSON.stringify({ playlistTrackIds }),
    }),
};

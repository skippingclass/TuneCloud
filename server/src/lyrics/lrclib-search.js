import {
  tidy,
  cleanTrackTitle,
  cleanTrackArtist,
  extractPrimaryArtist,
} from './trackname.js';
import {
  prepareTrackMeta,
  normalizePunctuationAndWhitespace,
  normalizeArtistName,
  matchLrclibTitle,
  matchArtists,
  maxDurationDiffMs,
  isLrclibDurationCompatible,
} from './trackmatch.js';

export const MAX_LRCLIB_ATTEMPTS = 12;
export const MAX_LRCLIB_MANUAL_ATTEMPTS = 6;
export const DECORATED_MAX_DURATION_DIFF_MS = 5000;

/**
 * Generates deduplicated LRCLIB query variants while keeping original expectedTitle/expectedArtist
 * for strict candidate validation.
 */
export function buildLrclibVariants(meta) {
  if (!meta || typeof meta !== 'object') return [];
  const rawTitle = tidy(meta.title);
  const rawArtist = tidy(meta.artist);
  if (!rawTitle) return [];

  const target = prepareTrackMeta({ ...meta, title: rawTitle, artist: rawArtist });
  const expectedTitle = tidy(target.expectedTitle || rawTitle);
  const expectedArtist = tidy(target.expectedArtist || '');
  const durationMs = Number.isFinite(target.durationMs) && target.durationMs > 0 ? target.durationMs : 0;
  const primaryFromExpected = extractPrimaryArtist(expectedArtist || target.artist);

  const variants = [];
  const seen = new Set();

  const addVariant = (candidate) => {
    const title = tidy(candidate.title);
    if (!title) return;
    const artist = tidy(candidate.artist);
    const key = `${normalizePunctuationAndWhitespace(title)}\u0000${normalizeArtistName(artist)}`;
    if (seen.has(key)) return;
    seen.add(key);
    variants.push({
      title,
      artist,
      primaryArtist: tidy(candidate.primaryArtist),
      expectedTitle,
      expectedArtist,
      durationMs,
    });
  };

  // 1. Primary variant (TuneCloud prepareTrackMeta: Artist - Title split + cleaned)
  addVariant({
    title: target.title || expectedTitle,
    artist: target.artist || expectedArtist,
    primaryArtist: primaryFromExpected,
  });

  // 2. Unsplit variant (cleaned raw title and artist separately)
  const unsplitTitle = cleanTrackTitle(rawTitle) || rawTitle;
  const unsplitArtist = cleanTrackArtist(rawArtist) || rawArtist;
  const unsplitPrimary = extractPrimaryArtist(rawArtist) || primaryFromExpected;
  addVariant({
    title: unsplitTitle,
    artist: unsplitArtist,
    primaryArtist: unsplitPrimary,
  });

  // 3. Title-only variant (empty query artist while keeping primaryArtist/expectedArtist intact)
  addVariant({
    title: target.title || expectedTitle,
    artist: '',
    primaryArtist: primaryFromExpected,
  });

  return variants;
}

function canonicalAttemptKey(kind, params) {
  const entries = [...params.entries()].sort((a, b) =>
    a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])
  );
  return `${kind}?${entries.map(([k, v]) => `${k}=${v}`).join('&')}`;
}

/**
 * Builds a prioritized, deduplicated, bounded LRCLIB HTTP attempt plan.
 */
export function buildLrclibAttempts(variants, { maxAttempts = MAX_LRCLIB_ATTEMPTS, searchOnly = false } = {}) {
  if (!Array.isArray(variants) || variants.length === 0) return [];
  const raw = [];

  variants.forEach((variant, variantIndex) => {
    const title = tidy(variant?.title);
    if (!title) return;
    const artist = tidy(variant?.artist);
    const primaryArtist = tidy(variant?.primaryArtist);
    const durationMs = Number(variant?.durationMs || 0);
    const durationSec = Number.isFinite(durationMs) && durationMs > 0 ? Math.round(durationMs / 1000) : 0;

    const add = (kind, entries, priority) => {
      if (searchOnly && kind !== 'search') return;
      const params = new URLSearchParams();
      for (const [k, v] of entries) {
        if (v === undefined || v === null) continue;
        const s = String(v).trim();
        if (!s) continue;
        params.set(k, s);
      }
      if ([...params.keys()].length === 0) return;
      raw.push({ kind, params, priority, variantIndex });
    };

    if (!artist) {
      // Title-only variant: priorities 5 and 6 only
      add('search', [['track_name', title]], 5);
      add('search', [['q', title]], 6);
      return;
    }

    const effectivePrimary = primaryArtist || artist;
    const hasDistinctFullArtist = artist.toLowerCase() !== effectivePrimary.toLowerCase();
    const durEntry = durationSec > 0 ? [['duration', String(durationSec)]] : [];

    // 0. /api/get with track_name, artist_name = primaryArtist, duration (if known)
    add('get', [['track_name', title], ['artist_name', effectivePrimary], ...durEntry], 0);

    // 1. /api/get with full artist if different from primary
    if (hasDistinctFullArtist) {
      add('get', [['track_name', title], ['artist_name', artist], ...durEntry], 1);
    }

    // 2. /api/search with track_name, artist_name = primaryArtist
    add('search', [['track_name', title], ['artist_name', effectivePrimary]], 2);

    // 3. /api/search with full artist if different from primary
    if (hasDistinctFullArtist) {
      add('search', [['track_name', title], ['artist_name', artist]], 3);
    }

    // 4. /api/search with q = "${title} ${primaryArtist}"
    add('search', [['q', `${title} ${effectivePrimary}`]], 4);
  });

  raw.sort((a, b) => (a.priority - b.priority) || (a.variantIndex - b.variantIndex));

  const seen = new Set();
  const attempts = [];
  const cap = Number.isFinite(maxAttempts) && maxAttempts > 0 ? Math.min(maxAttempts, MAX_LRCLIB_ATTEMPTS) : MAX_LRCLIB_ATTEMPTS;

  for (const item of raw) {
    const key = canonicalAttemptKey(item.kind, item.params);
    if (seen.has(key)) continue;
    seen.add(key);
    attempts.push({
      kind: item.kind,
      params: item.params,
      priority: item.priority,
    });
    if (attempts.length >= cap) break;
  }

  return attempts;
}

/**
 * Validates and scores a single LRCLIB candidate against prepared target track metadata.
 */
export function evaluateLrclibCandidate(target, candidate, { allowOmittedExactFields = false } = {}) {
  const invalid = {
    valid: false,
    score: -1,
    titleKind: 'none',
    artistMatch: false,
    durationDeltaMs: null,
    durationCompatible: false,
    hasSynced: false,
    hasPlain: false,
  };

  if (!target || !candidate || typeof candidate !== 'object') return invalid;

  const expectedTitle = tidy(target.expectedTitle || target.title || '');
  if (!expectedTitle) return invalid;

  const hasSynced = typeof candidate.syncedLyrics === 'string' && candidate.syncedLyrics.trim().length > 0;
  const hasPlain = typeof candidate.plainLyrics === 'string' && candidate.plainLyrics.trim().length > 0;
  if (!hasSynced && !hasPlain) return invalid;

  const candTitle = tidy(candidate.trackName || candidate.name || '');
  const candArtist = tidy(candidate.artistName || '');
  const expectedArtist = tidy(target.expectedArtist || target.artist || '');
  const omittedIdentityOnExactGet = allowOmittedExactFields && !candTitle && !candArtist;

  let titleRes;
  if (omittedIdentityOnExactGet) {
    titleRes = { matched: true, kind: 'exact' };
  } else {
    titleRes = matchLrclibTitle(candTitle, expectedTitle);
    if (!titleRes.matched) {
      return { ...invalid, hasSynced, hasPlain };
    }
  }

  let artistMatch = false;
  if (expectedArtist) {
    if (omittedIdentityOnExactGet) {
      artistMatch = true;
    } else {
      artistMatch = matchArtists(candArtist, expectedArtist);
      if (!artistMatch) {
        return {
          ...invalid,
          titleKind: titleRes.kind,
          hasSynced,
          hasPlain,
        };
      }
    }
  }

  const targetDurMs = Number(
    target.durationMs || (Number(target.duration || 0) > 0 ? Math.round(Number(target.duration) * 1000) : 0)
  ) || 0;
  const candDurSec = Number(candidate.duration || 0);
  const candDurMs = Number.isFinite(candDurSec) && candDurSec > 0 ? Math.round(candDurSec * 1000) : 0;
  const bothDurationsKnown = targetDurMs > 0 && candDurMs > 0;
  const durationDeltaMs = bothDurationsKnown ? Math.abs(targetDurMs - candDurMs) : null;
  const maxDiff = maxDurationDiffMs(targetDurMs);
  const durationCompatible = bothDurationsKnown
    ? isLrclibDurationCompatible(targetDurMs, candDurMs, maxDiff)
    : omittedIdentityOnExactGet;

  if (titleRes.kind === 'decorated') {
    if (!bothDurationsKnown || !isLrclibDurationCompatible(targetDurMs, candDurMs, DECORATED_MAX_DURATION_DIFF_MS)) {
      return {
        ...invalid,
        titleKind: titleRes.kind,
        artistMatch,
        durationDeltaMs,
        durationCompatible: false,
        hasSynced,
        hasPlain,
      };
    }
  } else if (bothDurationsKnown && !durationCompatible) {
    return {
      ...invalid,
      titleKind: titleRes.kind,
      artistMatch,
      durationDeltaMs,
      durationCompatible: false,
      hasSynced,
      hasPlain,
    };
  }

  let score = 0;
  score += hasSynced ? 50 : 20;
  score += titleRes.kind === 'exact' ? 40 : 15;
  if (artistMatch) score += 30;
  if (durationDeltaMs !== null) {
    if (durationDeltaMs <= 2000) score += 35;
    else if (durationDeltaMs <= 5000) score += 25;
    else if (durationDeltaMs <= 10000) score += 15;
    else if (durationDeltaMs <= maxDiff) score += 5;
  }

  return {
    valid: true,
    score,
    titleKind: titleRes.kind,
    artistMatch,
    durationDeltaMs,
    durationCompatible,
    hasSynced,
    hasPlain,
  };
}

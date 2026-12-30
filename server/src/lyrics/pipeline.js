import {
  fetchLrclibCandidate,
  fetchLrclibLyrics,
  readEmbeddedLyrics,
  readLocalLyricsAsync,
  searchLrclibCandidates,
} from '../lyrics.js';
import { cleanTrackTitle } from './trackname.js';
import {
  fetchLrcRedCandidate,
  fetchLrcRedLyrics,
  searchLrcRedCandidates,
} from '../lrc-red.js';
import { isLyricsSourceConfigured } from '../lyrics-settings.js';
import { fetchSpicyLyrics } from '../spicy-lyrics.js';
import { fetchAmllCandidate, fetchAmllLyrics, searchAmllCandidates } from './providers/amll.js';
import { fetchKugouCandidate, fetchKugouLyrics, searchKugouCandidates } from './providers/kugou.js';
import { fetchNeteaseCandidate, fetchNeteaseLyrics, searchNeteaseCandidates } from './providers/netease.js';
import { fetchQqMusicCandidate, fetchQqMusicLyrics, searchQqMusicCandidates } from './providers/qqmusic.js';
import { fetchUnisonCandidate, fetchUnisonLyrics, searchUnisonCandidates } from './providers/unison.js';
import {
  areVersionsCompatible,
  matchArtists,
  normalizeArtistName,
  normalizeTitleWithVersion,
  prepareTrackMeta,
} from './trackmatch.js';

const LOCAL_SOURCES = new Set(['local', 'embedded']);
const EXCLUSIVE_PRIMARY_SOURCES = new Set(['spicy_lyrics', 'lrc.red']);
const PARALLEL_BATCH_SIZE = 3;
const PROVIDER_TIMEOUT_MS = 4500;
const CANDIDATE_SEARCH_TIMEOUT_MS = 6000;

function qualityRank(result) {
  if (!result) return 0;
  if (!result.synced) return 1;
  if (result.type === 'syllable' || (Array.isArray(result.richLines) && result.richLines.some((l) => l.syllables?.length)) || result.enhancedLyrics) {
    return 3;
  }
  return 2;
}

async function runSingleSource(sourceId, { trackPath, cleanTitle, trackMeta, recentExternalPlain, timeoutMs, fetchImpl }) {
  const durationMs = Number(trackMeta?.duration || 0) > 0 ? Math.round(trackMeta.duration * 1000) : 0;
  if (sourceId === 'local') {
    return trackPath ? readLocalLyricsAsync(trackPath, cleanTitle, { durationMs }) : null;
  }
  if (sourceId === 'embedded') {
    return trackPath ? readEmbeddedLyrics(trackPath, { durationMs }) : null;
  }
  if (!trackMeta?.title || recentExternalPlain) return null;
  if (!isLyricsSourceConfigured(sourceId)) return null;

  const opts = { timeoutMs, ...(fetchImpl ? { fetchImpl } : {}) };
  switch (sourceId) {
    case 'spicy_lyrics':
      return fetchSpicyLyrics(trackMeta, opts);
    case 'lrc.red':
      return fetchLrcRedLyrics(trackMeta, opts);
    case 'amll':
      return fetchAmllLyrics(trackMeta, opts);
    case 'unison':
      return fetchUnisonLyrics(trackMeta, opts);
    case 'netease':
      return fetchNeteaseLyrics(trackMeta, opts);
    case 'kugou':
      return fetchKugouLyrics(trackMeta, opts);
    case 'qqmusic':
      return fetchQqMusicLyrics(trackMeta, opts);
    case 'lrclib':
      return fetchLrclibLyrics(trackMeta, opts);
    default:
      return null;
  }
}

/**
 * Resolves lyrics across user-prioritized sources:
 * - Instant local/embedded and exclusive configured primaries (spicy_lyrics, lrc.red) run strictly in order so
 *   downstream providers aren't queried unnecessarily when they succeed.
 * - Remaining keyless network providers run in parallel batches of 3 for fast latency, preferring word-synced
 *   results over line-synced within a batch while breaking ties by user priority.
 */
export async function resolveLyricsFromPipeline({
  enabledSources,
  trackPath,
  trackMeta,
  recentExternalPlain = false,
  timeoutMs = PROVIDER_TIMEOUT_MS,
  fetchImpl = undefined,
}) {
  const cleanTitle = cleanTrackTitle(trackMeta?.title);
  let firstPlain = null;
  let i = 0;

  while (i < enabledSources.length) {
    const sourceId = enabledSources[i];

    // 1. Run local/embedded and exclusive primary providers one by one in exact priority order.
    if (LOCAL_SOURCES.has(sourceId) || EXCLUSIVE_PRIMARY_SOURCES.has(sourceId)) {
      const res = await runSingleSource(sourceId, {
        trackPath, cleanTitle, trackMeta, recentExternalPlain, timeoutMs, fetchImpl,
      }).catch(() => null);
      if (res) {
        if (res.synced) return res;
        if (!firstPlain) firstPlain = res;
      }
      i++;
      continue;
    }

    // 2. Collect up to PARALLEL_BATCH_SIZE consecutive keyless network providers and race them in parallel.
    const batch = [];
    while (
      i < enabledSources.length
      && batch.length < PARALLEL_BATCH_SIZE
      && !LOCAL_SOURCES.has(enabledSources[i])
      && !EXCLUSIVE_PRIMARY_SOURCES.has(enabledSources[i])
    ) {
      batch.push(enabledSources[i]);
      i++;
    }

    const settled = await Promise.all(
      batch.map((id) =>
        runSingleSource(id, {
          trackPath, cleanTitle, trackMeta, recentExternalPlain, timeoutMs, fetchImpl,
        }).catch(() => null)
      )
    );

    // Pick best synced result in batch: prefer syllable over line, tie-break by priority order.
    let bestSynced = null;
    let bestRank = 0;
    for (const res of settled) {
      if (!res) continue;
      if (res.synced) {
        const rank = qualityRank(res);
        if (rank > bestRank) {
          bestRank = rank;
          bestSynced = res;
        }
      } else if (!firstPlain) {
        firstPlain = res;
      }
    }

    if (bestSynced) return bestSynced;
  }

  return firstPlain;
}

const CANDIDATE_PROVIDERS = {
  'lrc.red': { search: searchLrcRedCandidates, fetch: fetchLrcRedCandidate },
  amll: { search: searchAmllCandidates, fetch: fetchAmllCandidate },
  unison: { search: searchUnisonCandidates, fetch: fetchUnisonCandidate },
  netease: { search: searchNeteaseCandidates, fetch: fetchNeteaseCandidate },
  kugou: { search: searchKugouCandidates, fetch: fetchKugouCandidate },
  qqmusic: { search: searchQqMusicCandidates, fetch: fetchQqMusicCandidate },
  lrclib: { search: searchLrclibCandidates, fetch: fetchLrclibCandidate },
};

function tokenizeWords(normalizedStr) {
  return String(normalizedStr || '').split(/\s+/).filter(Boolean);
}

/**
 * Scores and filters candidate search hits against the target track metadata so unrelated
 * fuzzy OR-matches (e.g. "Thriller" when searching "THRILL PILL - Аптека 3") are eliminated
 * and exact / word-synced matches rise to the top.
 */
export function filterAndRankCandidates(candidates, trackMeta, providerOrder = []) {
  if (!Array.isArray(candidates) || candidates.length === 0) return [];
  const target = prepareTrackMeta(trackMeta);
  const targetTitleInfo = normalizeTitleWithVersion(target.expectedTitle || target.title);
  const targetNormTitle = targetTitleInfo.normalized;
  const targetTitleTokens = tokenizeWords(targetNormTitle);
  const targetLongTokens = targetTitleTokens.filter((t) => t.length >= 2);
  const targetNormArtist = normalizeArtistName(target.expectedArtist || target.artist);
  const targetArtistTokens = tokenizeWords(targetNormArtist);
  const targetDurSec = Number(target.duration || 0) || 0;

  const orderIndex = new Map();
  providerOrder.forEach((id, i) => orderIndex.set(id, i));

  const scored = [];
  for (const cand of candidates) {
    const candTitleInfo = normalizeTitleWithVersion(cand.title || '');
    const candNormTitle = candTitleInfo.normalized;
    const candTitleTokens = tokenizeWords(candNormTitle);
    const candTitleSet = new Set(candTitleTokens);

    // 1. Title relevance (strictly required)
    let titleScore = 0;
    let exactTitle = false;
    if (targetNormTitle && candNormTitle) {
      if (candNormTitle === targetNormTitle) {
        exactTitle = true;
        titleScore = areVersionsCompatible(targetTitleInfo.version, candTitleInfo.version) ? 100 : 75;
      } else if (
        (candNormTitle.length >= 3 && targetNormTitle.includes(candNormTitle))
        || (targetNormTitle.length >= 3 && candNormTitle.includes(targetNormTitle))
      ) {
        titleScore = 55;
      } else if (targetTitleTokens.length > 0 && candTitleTokens.length > 0) {
        const matched = targetTitleTokens.filter((t) => candTitleSet.has(t));
        const matchedLong = targetLongTokens.filter((t) => candTitleSet.has(t));
        if (matched.length === 0) continue; // Zero title overlap -> hard reject junk
        if (targetLongTokens.length > 0 && matchedLong.length === 0) continue; // Only matched a 1-char number/letter
        const recall = matched.length / targetTitleTokens.length;
        const precision = matched.length / candTitleTokens.length;
        if (recall < 0.5) continue;
        titleScore = Math.round(recall * 35 + precision * 15);
      } else {
        continue;
      }
    } else if (targetNormTitle) {
      continue;
    }

    // 2. Artist relevance
    let artistScore = 0;
    let artistMatched = false;
    if (targetNormArtist) {
      if (cand.artist && matchArtists(cand.artist, target.expectedArtist || target.artist)) {
        artistScore = 50;
        artistMatched = true;
      } else if (cand.artist) {
        const candArtistTokens = new Set(tokenizeWords(normalizeArtistName(cand.artist)));
        const sharedArtist = targetArtistTokens.filter((t) => t.length >= 2 && candArtistTokens.has(t));
        if (sharedArtist.length > 0) {
          artistScore = 20;
          artistMatched = true;
        }
      }
      // If artist doesn't match at all AND title isn't an exact match, drop noisy hits
      if (!artistMatched && !exactTitle) continue;
    }

    // 3. Duration proximity
    let durationScore = 0;
    const candDurSec = Number(cand.durationSec || 0) || 0;
    if (targetDurSec > 0 && candDurSec > 0) {
      const diff = Math.abs(candDurSec - targetDurSec);
      if (diff <= 3) durationScore = 30;
      else if (diff <= 8) durationScore = 18;
      else if (diff <= 15) durationScore = 8;
      else if (diff > 45) {
        if (!artistMatched) continue;
        durationScore = -25;
      }
    }

    // 4. Sync quality bonus (tie-breaker for same track)
    const syncScore = cand.syncType === 'word' ? 12 : cand.syncType === 'line' ? 6 : 0;

    const totalScore = titleScore + artistScore + durationScore + syncScore;
    scored.push({
      cand,
      totalScore,
      prio: orderIndex.has(cand.providerId) ? orderIndex.get(cand.providerId) : 999,
    });
  }

  scored.sort((a, b) => (b.totalScore - a.totalScore) || (a.prio - b.prio));
  return scored.map((entry) => entry.cand);
}

/**
 * Searches lyric candidates in parallel across all enabled online candidate-capable providers.
 */
export async function searchAllCandidates({
  enabledSources,
  trackMeta,
  timeoutMs = CANDIDATE_SEARCH_TIMEOUT_MS,
  fetchImpl = undefined,
}) {
  const activeIds = enabledSources.filter((id) => CANDIDATE_PROVIDERS[id] && isLyricsSourceConfigured(id));
  if (activeIds.length === 0 || !trackMeta?.title) return [];

  const opts = { timeoutMs, ...(fetchImpl ? { fetchImpl } : {}) };
  const results = await Promise.all(
    activeIds.map(async (id) => {
      try {
        const items = await CANDIDATE_PROVIDERS[id].search(trackMeta, opts);
        return Array.isArray(items) ? items : [];
      } catch {
        return [];
      }
    })
  );

  // Deduplicate by providerId:id, then filter out unrelated fuzzy junk and rank by relevance
  const seen = new Set();
  const merged = [];
  for (const list of results) {
    for (const cand of list) {
      const key = `${cand.providerId}:${cand.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(cand);
    }
  }
  return filterAndRankCandidates(merged, trackMeta, activeIds);
}

/**
 * Fetches lyrics for a specifically selected candidate from a provider.
 */
export async function fetchCandidateFromProvider(providerId, candidateId, trackMeta, opts = {}) {
  const handler = CANDIDATE_PROVIDERS[providerId];
  if (!handler || !isLyricsSourceConfigured(providerId)) return null;
  try {
    return await handler.fetch(candidateId, trackMeta, { timeoutMs: CANDIDATE_SEARCH_TIMEOUT_MS, ...opts });
  } catch {
    return null;
  }
}

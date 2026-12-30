// Ported from plasma_lrc/src/core/trackmatch.h & trackname.cpp
import { cleanTrackTitle, cleanTrackArtist, splitTrackArtistAndTitle } from './trackname.js';

const DASH_PUNCT_RE = /[_/\-:;~–—−\\]/g;
const REMOVE_PUNCT_RE = /[.,!?@#%^&*()[\]{}（）【】《》]/g;
const ARTIST_SPLIT_RE = /[;,]|(?:\s+\/\s+)|(?:\s+and\s+)|\s*&\s*|\s+(?:feat|ft)\.?\s+|、/i;

const LIVE_RE = /(\b(?:live|concert|en\s+vivo|unplugged)\b|现场|現場)/i;
const ACOUSTIC_RE = /\b(acoustic|piano\s+version|strings?\s+version|orchestral)\b/i;
const REMIX_RE = /\b(remix|club\s+mix|extended\s+mix|dance\s+mix|vip\s+mix|dub\s+mix|dub|vip)\b/i;
const INSTRUMENTAL_RE = /(\b(?:instrumental|karaoke)\b|伴奏)/i;
const SLOWED_RE = /\b(slowed(?:\s*\+\s*reverb)?|slowed\s+down|chopped\s+and\s+screwed)\b/i;
const SPED_UP_RE = /\b(sped\s+up|speed\s+up|nightcore)\b/i;

const MAX_META_LEN = 512;
const BRACKET_RE = /\s*[([（【]([^([（【)\]）】]+)[)\]）】]/g;
const VERSION_KEYWORD_RE = /(?:\b(?:live|concert|en\s+vivo|unplugged|acoustic|piano\s+version|strings?\s+version|orchestral|remix|club\s+mix|extended\s+mix|dance\s+mix|vip|dub|instrumental|karaoke|slowed(?:\s*\+\s*reverb)?|slowed\s+down|chopped\s+and\s+screwed|sped\s+up|speed\s+up|nightcore)\b|现场|現場|伴奏)/i;
const BRACKET_VERSION_REMOVE_RE = /\s*[([（【][^([（【)\]）】]*(?:\b(?:live|concert|en\s+vivo|unplugged|acoustic|piano\s+version|strings?\s+version|orchestral|remix|club\s+mix|extended\s+mix|dance\s+mix|vip|dub|instrumental|karaoke|slowed(?:\s*\+\s*reverb)?|slowed\s+down|chopped\s+and\s+screwed|sped\s+up|speed\s+up|nightcore)\b|现场|現場|伴奏)[^([（【)\]）】]*[)\]）】]/gi;
const DASH_SEP_RE = /\s+[-–—−]\s+/g;
const TRAILING_VERSION_RE = /\s+\b(acoustic|remix|instrumental|slowed|sped\s+up|nightcore)\b(?:\s+(?:version|mix|edit))?$|\s+\blive\s+(?:version|recording|session|at\s+.+|in\s+.+|from\s+.+)$/i;
const FEATURE_WITH_RE = /\s*[([（【]\s*(?:feat|ft|with)\.?\s[^([（【)\]）】]*[)\]）】]/gi;
const OFFICIAL_BRACKET_RE = /\s*[([（【][^([（【)\]）】]*(?:official|官方|video|audio|mv|m\/v|lyrics?|visuali[sz]er|hd|hq|4k|clip)[^([（【)\]）】]*[)\]）】]/gi;
const EDITION_BRACKET_RE = /\s*[([（【][^([（【)\]）】]*(?:re-?master(?:ed)?|deluxe(?:\s+edition)?|anniversary(?:\s+edition)?|original\s+mix|album\s+version|single\s+version|bonus\s+track)[^([（【)\]）】]*[)\]）】]/gi;
const EDITION_DASH_RE = /\s+[-–—−]\s+(?:\d{4}\s+)?(?:re-?master(?:ed)?|deluxe(?:\s+edition)?|anniversary(?:\s+edition)?|original\s+mix|album\s+version|single\s+version|bonus\s+track)\b.*$/i;
const TRAILING_HANDLE_RE = /\s+@[\p{L}\p{N}_.-]+$/u;

export function normalizePunctuationAndWhitespace(str) {
  return String(str || '')
    .replace(/\$/g, 's')
    .replace(/['\u2019\u2018\u02BC"\u201C\u201D\u00AB\u00BB]/g, '')
    .replace(DASH_PUNCT_RE, ' ')
    .replace(REMOVE_PUNCT_RE, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .normalize('NFC');
}

export function normalizeArtistName(artist) {
  return normalizePunctuationAndWhitespace(cleanTrackArtist(artist).trim());
}

export function extractArtistList(artistStr) {
  const cleaned = cleanTrackArtist(artistStr);
  if (!cleaned) return [];
  const result = [];
  for (const part of cleaned.split(ARTIST_SPLIT_RE)) {
    const norm = normalizeArtistName(part);
    if (norm && !result.includes(norm)) result.push(norm);
  }
  return result;
}

export function areVersionsCompatible(v1, v2) {
  if (v1.isLive !== v2.isLive) return false;
  if (v1.isAcoustic !== v2.isAcoustic) return false;
  if (v1.isInstrumental !== v2.isInstrumental) return false;
  if (v1.isRemix !== v2.isRemix) return false;
  if (v1.isSlowed !== v2.isSlowed) return false;
  if (v1.isSpedUp !== v2.isSpedUp) return false;
  if (v1.isRemix && v2.isRemix && v1.specificRemix && v2.specificRemix && v1.specificRemix !== v2.specificRemix) {
    return false;
  }
  return true;
}

function inspectAndExtractVersion(text, ver) {
  const lower = String(text || '').toLowerCase();
  if (LIVE_RE.test(lower)) ver.isLive = true;
  if (ACOUSTIC_RE.test(lower)) ver.isAcoustic = true;
  if (INSTRUMENTAL_RE.test(lower)) ver.isInstrumental = true;
  if (SLOWED_RE.test(lower)) ver.isSlowed = true;
  if (SPED_UP_RE.test(lower)) ver.isSpedUp = true;
  if (REMIX_RE.test(lower)) {
    ver.isRemix = true;
    const desc = normalizePunctuationAndWhitespace(lower.replace(REMIX_RE, ''));
    if (desc) ver.specificRemix = desc;
  }
}

export function normalizeTitleWithVersion(title) {
  let t = String(title || '').slice(0, MAX_META_LEN).trim();
  const ver = {
    isLive: false,
    isAcoustic: false,
    isRemix: false,
    isInstrumental: false,
    isSlowed: false,
    isSpedUp: false,
    specificRemix: '',
  };

  for (const m of t.matchAll(BRACKET_RE)) {
    inspectAndExtractVersion(m[1], ver);
  }
  t = t.replace(BRACKET_VERSION_REMOVE_RE, '');

  DASH_SEP_RE.lastIndex = 0;
  let dashSep;
  while ((dashSep = DASH_SEP_RE.exec(t)) !== null) {
    const suffix = t.slice(dashSep.index + dashSep[0].length);
    if (VERSION_KEYWORD_RE.test(suffix)) {
      inspectAndExtractVersion(suffix, ver);
      t = t.slice(0, dashSep.index);
      break;
    }
  }

  const trailingMatch = t.match(TRAILING_VERSION_RE);
  if (trailingMatch) {
    inspectAndExtractVersion(trailingMatch[0], ver);
    t = t.replace(TRAILING_VERSION_RE, '');
  }

  t = t.replace(FEATURE_WITH_RE, '');
  t = t.replace(OFFICIAL_BRACKET_RE, '');
  t = t.replace(EDITION_BRACKET_RE, '');
  t = t.replace(EDITION_DASH_RE, '');
  t = cleanTrackTitle(t);

  return { normalized: normalizePunctuationAndWhitespace(t), version: ver };
}

export function matchTitles(candidateTitle, targetTitle) {
  if (!String(candidateTitle || '').trim() || !String(targetTitle || '').trim()) return false;
  const cand = normalizeTitleWithVersion(candidateTitle);
  const target = normalizeTitleWithVersion(targetTitle);
  if (!cand.normalized || !target.normalized) return false;
  if (!areVersionsCompatible(target.version, cand.version)) return false;
  return cand.normalized === target.normalized;
}

function stripTrailingHandles(title) {
  let s = String(title || '').slice(0, MAX_META_LEN).trim();
  while (TRAILING_HANDLE_RE.test(s)) {
    s = s.replace(TRAILING_HANDLE_RE, '').trim();
  }
  return s;
}

function mergeVersions(v1, v2) {
  return {
    isLive: v1.isLive || v2.isLive,
    isAcoustic: v1.isAcoustic || v2.isAcoustic,
    isRemix: v1.isRemix || v2.isRemix,
    isInstrumental: v1.isInstrumental || v2.isInstrumental,
    isSlowed: v1.isSlowed || v2.isSlowed,
    isSpedUp: v1.isSpedUp || v2.isSpedUp,
    specificRemix: v1.specificRemix || v2.specificRemix || '',
  };
}

export function matchLrclibTitle(candidateTitle, targetTitle) {
  const rawCand = String(candidateTitle || '').trim();
  const rawTarget = String(targetTitle || '').trim();
  if (!rawCand || !rawTarget) return { matched: false, kind: 'none' };

  const candFull = normalizeTitleWithVersion(rawCand);
  const targetFull = normalizeTitleWithVersion(rawTarget);
  if (!candFull.normalized || !targetFull.normalized) return { matched: false, kind: 'none' };
  if (!areVersionsCompatible(targetFull.version, candFull.version)) {
    return { matched: false, kind: 'none' };
  }
  if (candFull.normalized === targetFull.normalized) {
    return { matched: true, kind: 'exact' };
  }

  const candStrippedRaw = stripTrailingHandles(rawCand);
  const targetStrippedRaw = stripTrailingHandles(rawTarget);
  if (candStrippedRaw === rawCand && targetStrippedRaw === rawTarget) {
    return { matched: false, kind: 'none' };
  }

  const candBase = normalizeTitleWithVersion(candStrippedRaw);
  const targetBase = normalizeTitleWithVersion(targetStrippedRaw);
  if (!candBase.normalized || !targetBase.normalized) return { matched: false, kind: 'none' };

  const candMergedVer = mergeVersions(candFull.version, candBase.version);
  const targetMergedVer = mergeVersions(targetFull.version, targetBase.version);
  if (!areVersionsCompatible(targetMergedVer, candMergedVer)) {
    return { matched: false, kind: 'none' };
  }
  if (candBase.normalized === targetBase.normalized) {
    return { matched: true, kind: 'decorated' };
  }
  return { matched: false, kind: 'none' };
}

export function maxDurationDiffMs(targetMs) {
  const ms = Number(targetMs || 0);
  return Number.isFinite(ms) && ms > 0 ? Math.max(10000, ms * 0.05) : 0;
}

export function isLrclibDurationCompatible(targetMs, candidateMs, maxDiffMs = maxDurationDiffMs(targetMs)) {
  const tMs = Number(targetMs || 0);
  const cMs = Number(candidateMs || 0);
  if (!Number.isFinite(tMs) || tMs <= 0 || !Number.isFinite(cMs) || cMs <= 0) return false;
  const limit = Number.isFinite(maxDiffMs) && maxDiffMs > 0 ? maxDiffMs : maxDurationDiffMs(tMs);
  return Math.abs(tMs - cMs) <= limit;
}

export function matchArtists(candidateArtistsInput, targetArtist) {
  const normTarget = normalizeArtistName(targetArtist);
  if (!normTarget) return true;

  const candidateArtists = Array.isArray(candidateArtistsInput)
    ? candidateArtistsInput
    : [candidateArtistsInput];

  const targetList = extractArtistList(targetArtist);
  const targetPrimary = targetList[0] || normTarget;

  const candList = [];
  for (const c of candidateArtists) {
    for (const p of extractArtistList(c)) {
      if (!candList.includes(p)) candList.push(p);
    }
  }
  if (candList.length === 0) return false;

  const candPrimary = candList[0];
  if (targetPrimary === candPrimary) return true;
  if (candList.join(' ') === normTarget) return true;
  if (candList.includes(targetPrimary)) return true;
  if (targetList.includes(candPrimary)) return true;
  return false;
}

export function matchDurations(targetDurationMs, candidateDurationMs, maxDiffMs = 4000) {
  if (!targetDurationMs || targetDurationMs <= 0 || !candidateDurationMs || candidateDurationMs <= 0) return true;
  return Math.abs(targetDurationMs - candidateDurationMs) <= maxDiffMs;
}

export function matchCandidate(target, candidateTitle, candidateArtists, candidateDurationMs = 0, maxDurationDiffMs = 4000) {
  const expTitle = String(target.expectedTitle || target.title || '').trim();
  const expArtist = String(target.expectedArtist || target.artist || '').trim();
  const targetDurationMs = Number(target.durationMs || (target.duration ? target.duration * 1000 : 0)) || 0;

  if (!matchTitles(candidateTitle, expTitle)) return false;
  if (expArtist && !matchArtists(candidateArtists, expArtist)) return false;
  if (!matchDurations(targetDurationMs, candidateDurationMs, maxDurationDiffMs)) return false;
  return true;
}

export function validateExactLookupMetadata(target, responseTitle, responseArtist, responseDurationMs = 0, maxDurationDiffMs = 4000) {
  const expTitle = String(target.expectedTitle || target.title || '').trim();
  const expArtist = String(target.expectedArtist || target.artist || '').trim();
  const targetDurationMs = Number(target.durationMs || (target.duration ? target.duration * 1000 : 0)) || 0;

  const rTitle = String(responseTitle || '').trim();
  if (rTitle && expTitle && !matchTitles(rTitle, expTitle)) return false;

  const rArtist = String(responseArtist || '').trim();
  if (rArtist && expArtist && !matchArtists(rArtist, expArtist)) return false;

  if (responseDurationMs > 0 && targetDurationMs > 0 && !matchDurations(targetDurationMs, responseDurationMs, maxDurationDiffMs)) {
    return false;
  }
  return true;
}

/**
 * Prepares normalized query metadata while keeping expectedTitle/expectedArtist for validation.
 */
export function prepareTrackMeta(meta) {
  const rawTitle = String(meta?.title || '').trim();
  const rawArtist = String(meta?.artist || '').trim();
  const { artist: splitArtist, title: splitTitle } = splitTrackArtistAndTitle(rawArtist, rawTitle);
  const cleanedTitle = cleanTrackTitle(splitTitle) || splitTitle;
  const cleanedArtist = cleanTrackArtist(splitArtist) || splitArtist;
  const duration = Number(meta?.duration || 0) || 0;
  return {
    title: cleanedTitle,
    artist: cleanedArtist,
    album: String(meta?.album || '').trim(),
    duration,
    durationMs: duration > 0 ? Math.round(duration * 1000) : 0,
    expectedTitle: splitTitle,
    expectedArtist: splitArtist,
    rawTitle,
    rawArtist,
  };
}

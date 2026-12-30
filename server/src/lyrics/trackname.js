const MAX_META_LEN = 512;

// Bracketed noise: (Official Video), [4K], (Lyrics), (MV), (Премьера), (текст песни), etc.
const BRACKETED_NOISE = /[[(]\s*(?:(?:official\s*)?(?:music\s*)?(?:video|audio|lyrics?(?:\s*video)?|visuali[sz]er|mv|m\/v|hd|hq|live|clip(?:\s*officiel)?|videoclip|клип|текст(?:\s*песни)?|official)\s*|(?:4k|1080p|премьера)[^()[\]]*)[\])]/gi;
const CHAPTER_TAIL = /\s*[|｜].*$/g;
const FEATURE_BRACKET = /\s*[[(]\s*(?:feat|ft)\.?\s[^()[\]]*[)\]]/gi;
const FEATURE_TAIL = /\s+(?:feat|ft)\.?\s.*$/gi;
const QUALITY_TAIL = /\s+(?:4k|hd|hq|mv|m\/v)\s*$/gi;
const LEADING_TRACK_NUM = /^\s*\d{1,3}[\s.-]+/;
const AUDIO_EXT = /\.(?:mp3|flac|m4a|wav|ogg|opus|aac|wma)$/i;
const TRAILING_DASH_CHAR = /[\s\-–—−]/;

const TOPIC_SUFFIX = /\s*-\s*Topic$/i;
const VEVO_SUFFIX = /\s*VEVO$/i;
const ARTIST_FEATURE_BRACKET = /\s*[,;]?\s*\((?:feat|ft)\.?\s[^()]*\)/gi;
const ARTIST_FEATURE_TAIL = /\s*[,;]?\s+(?:feat|ft)\.?\s.*$/gi;
const OFFICIAL_SUFFIX = /\s+(?:official|официальный)\s*$/gi;

export function tidy(str) {
  return String(str || '').replace(/\s+/g, ' ').trim();
}

/**
 * Clean track title by removing bracketed noise, extensions, track numbers, and feature suffixes
 * Following plasma-lrc cleaning heuristics.
 */
export function cleanTrackTitle(title) {
  if (!title) return '';
  let cleaned = tidy(String(title).slice(0, MAX_META_LEN));
  cleaned = cleaned.replace(AUDIO_EXT, '');
  cleaned = cleaned.replace(LEADING_TRACK_NUM, '');
  cleaned = cleaned.replace(BRACKETED_NOISE, '');
  cleaned = cleaned.replace(CHAPTER_TAIL, '');
  cleaned = cleaned.replace(FEATURE_BRACKET, '');
  cleaned = cleaned.replace(FEATURE_TAIL, '');
  cleaned = tidy(cleaned);

  let end = cleaned.length;
  while (end > 0 && TRAILING_DASH_CHAR.test(cleaned[end - 1])) {
    end -= 1;
  }
  cleaned = cleaned.slice(0, end);

  cleaned = cleaned.replace(QUALITY_TAIL, '');
  return tidy(cleaned);
}

/**
 * Clean artist name by stripping VEVO, Topic, feature tags
 */
export function cleanTrackArtist(artist) {
  if (!artist) return '';
  let cleaned = tidy(String(artist).slice(0, MAX_META_LEN));
  cleaned = cleaned.replace(TOPIC_SUFFIX, '');
  cleaned = cleaned.replace(VEVO_SUFFIX, '');
  cleaned = cleaned.replace(ARTIST_FEATURE_BRACKET, '');
  cleaned = cleaned.replace(ARTIST_FEATURE_TAIL, '');
  cleaned = tidy(cleaned);
  cleaned = cleaned.replace(OFFICIAL_SUFFIX, '');
  return tidy(cleaned);
}

/**
 * Extract primary artist when multiple artists are credited (comma, slash, &, feat)
 */
export function extractPrimaryArtist(artist) {
  const cleaned = cleanTrackArtist(artist);
  if (!cleaned) return '';
  const parts = cleaned.split(/\s*[,;]\s*|\s+(?:feat\.?|ft\.?|featuring|vs\.?)\s+/i);
  return tidy(parts[0] || cleaned);
}

/**
 * Split "Artist - Title" format if artist is embedded in title
 */
export function splitTrackArtistAndTitle(artist, title) {
  let a = tidy(artist);
  let t = tidy(title);
  const match = t.match(/^(.+?)\s+[-–—−]\s+(.+)$/);
  if (match) {
    const left = tidy(match[1]);
    const right = tidy(match[2]);
    if (left && right) {
      if (!a || a.toLowerCase().includes(left.toLowerCase()) || left.toLowerCase().includes(a.toLowerCase())) {
        a = left;
        t = right;
      }
    }
  }
  return { artist: a, title: t };
}

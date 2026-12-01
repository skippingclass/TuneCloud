// Ported from plasma_lrc/src/parsers/lyricfilter.h

const STATIC_NOTICES = [
  '纯音乐',
  '请欣赏',
  '请您欣赏',
  '没有填词',
  '暂无歌词',
  '无歌词',
];

const SECTION_RE = /^(?:intro|outro|verse(?:\s*\d+)?|chorus(?:\s*\d+)?|pre-chorus(?:\s*\d+)?|post-chorus(?:\s*\d+)?|hook(?:\s*\d+)?|bridge(?:\s*\d+)?|interlude|instrumental|куплет(?:\s*\d+)?|припев(?:\s*\d+)?|бридж(?:\s*\d+)?|интро|аутро|вступление|кода|предприпев)(?:\s*[:：].*)?$/i;

const ROLE_DELIM_RE = /[/&+,、;]+/;

const KNOWN_ROLES = new Set([
  // Chinese
  '作词', '作曲', '编曲', '制作人', '制作', '监制', '企划', '统筹', '出品',
  '发行', '混音', '母带', '录音', '和声', '吉他', '贝斯', '鼓', '键盘',
  '弦乐', '小提琴', '大提琴', '钢琴', '缩混', '人声', '演唱', '歌手', '原唱',
  '词', '曲', '版权', 'op', 'sp',
  // English
  'vocals', 'producer', 'mastering', 'mixer', 'mixing', 'engineer',
  'personnel', 'composer', 'lyricist', 'arranger', 'lyrics', 'words',
  'music', 'artist', 'performed by', 'written by', 'produced by', 'recorded by',
  'lyrics by', 'music by', 'composed by', 'arranged by', 'mixed by', 'mastered by',
  'executive producer', 'mastering engineer', 'mixing engineer', 'recording engineer',
  'sound engineer', 'lead vocals', 'backing vocals', 'background vocals',
  // Russian
  'слова', 'музыка', 'вокал', 'продюсер', 'сведение', 'мастеринг',
  'исполнитель', 'автор слов', 'автор музыки', 'аранжировка',
]);

const SEPARATED_PREFIXES = [
  'written by ',
  'produced by ',
  'recorded by ',
  'lyrics by ',
  'composed by ',
  'arranged by ',
  'mixed by ',
  'mastered by ',
  'music by ',
  'автор слов ',
  'автор музыки ',
  '作词 ',
  '作曲 ',
  '编曲 ',
  '制作人 ',
  '制作 ',
  '监制 ',
  '演唱 ',
  '歌手 ',
  '出品 ',
  '词 ',
  '曲 ',
];

/**
 * Detects non-sung credits, role attributions, instrumental notices, and [Verse]/[Chorus] headers.
 */
export function isCreditOrNotice(text) {
  const t = String(text || '').trim();
  if (!t) return false;

  for (const notice of STATIC_NOTICES) {
    if (t.includes(notice)) return true;
  }

  const lower = t.toLowerCase();
  if (lower === 'instrumental' || lower === '[instrumental]' || lower === '(instrumental)') {
    return true;
  }

  if ((t.startsWith('[') && t.endsWith(']')) || (t.startsWith('\u3010') && t.endsWith('\u3011'))) {
    const inner = t.slice(1, -1).trim();
    if (SECTION_RE.test(inner)) return true;
  }

  const idxAscii = t.indexOf(':');
  const idxFull = t.indexOf('\uFF1A');
  let colonIdx = -1;
  if (idxAscii !== -1 && idxFull !== -1) colonIdx = Math.min(idxAscii, idxFull);
  else if (idxAscii !== -1) colonIdx = idxAscii;
  else colonIdx = idxFull;

  if (colonIdx !== -1) {
    let prefix = t.slice(0, colonIdx).trim();
    if ((prefix.startsWith('[') && prefix.endsWith(']')) || (prefix.startsWith('(') && prefix.endsWith(')'))) {
      prefix = prefix.slice(1, -1).trim();
    }
    const rawParts = prefix.split(ROLE_DELIM_RE).map((p) => p.trim().toLowerCase()).filter(Boolean);
    if (rawParts.length > 0 && rawParts.every((part) => KNOWN_ROLES.has(part))) {
      return true;
    }
  }

  for (const sep of SEPARATED_PREFIXES) {
    if (lower.startsWith(sep) && t.slice(sep.length).trim().length > 0) {
      return true;
    }
  }

  return false;
}

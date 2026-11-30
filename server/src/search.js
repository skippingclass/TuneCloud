import { escapeLike } from './paths.js';

export function normalizeSearchText(value) {
  return String(value || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/['’`´]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export function normalizeSearchTokens(value) {
  const norm = normalizeSearchText(value);
  if (!norm) return [];
  return [...new Set(norm.split(/\s+/).filter(Boolean))].slice(0, 8);
}

/** SQL expression normalizing a column or expression to match `normalizeSearchText`. */
export function sqlNormalizeExpr(sqlExpr) {
  return `trim(regexp_replace(translate(lower(COALESCE(${sqlExpr}, '')), '''’\`´', ''), '[^[:alnum:]]+', ' ', 'g'))`;
}

/**
 * Builds a punctuation-insensitive, multi-word SQL search predicate and appends bound params.
 * Matches either the literal substring (preserving symbol-only searches like "$$$") OR every
 * normalized query word across the combined columns (so "mr kill myself" matches "Mr. Kill Myself",
 * "dont" matches "Don't", and "artist title" queries match across fields).
 */
export function buildSearchPredicate(columns, rawQuery, params) {
  const clean = String(rawQuery || '').trim();
  const rawPattern = `%${escapeLike(clean)}%`;
  params.push(rawPattern);
  const rawIdx = params.length;
  const rawMatch = `(${columns.map((col) => `${col} ILIKE $${rawIdx}`).join(' OR ')})`;

  const tokens = normalizeSearchTokens(clean);
  if (tokens.length === 0) return rawMatch;

  const combined = columns.length === 1
    ? `COALESCE(${columns[0]}, '')`
    : `concat_ws(' ', ${columns.join(', ')})`;
  const normCombined = sqlNormalizeExpr(combined);

  const tokenClauses = tokens.map((tok) => {
    params.push(`%${escapeLike(tok)}%`);
    return `${normCombined} LIKE $${params.length}`;
  });

  return `(${rawMatch} OR (${tokenClauses.join(' AND ')}))`;
}

/** Builds a relevance CASE expression for ordering search results (exact -> prefix -> substring -> token). */
export function buildSearchRank(primaryCol, rawQuery, params) {
  const normQuery = normalizeSearchText(rawQuery);
  if (!normQuery) return '0';
  const normPrimary = sqlNormalizeExpr(primaryCol);
  params.push(normQuery, `${escapeLike(normQuery)}%`, `%${escapeLike(normQuery)}%`);
  const eqIdx = params.length - 2;
  const preIdx = params.length - 1;
  const subIdx = params.length;
  return `CASE
    WHEN ${normPrimary} = $${eqIdx} THEN 0
    WHEN ${normPrimary} LIKE $${preIdx} THEN 1
    WHEN ${normPrimary} LIKE $${subIdx} THEN 2
    ELSE 3
  END`;
}

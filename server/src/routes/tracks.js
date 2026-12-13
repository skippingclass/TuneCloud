import { query, transaction } from '../db.js';
import { requireAuth } from '../auth.js';
import { escapeLike } from '../paths.js';
import { buildSearchPredicate, buildSearchRank } from '../search.js';
import { fetchLrcRedLyrics } from '../lrc-red.js';
import { isSpicyLyricsCacheExpired } from '../spicy-lyrics.js';
import {
  decorateLyricsSettings,
  effectiveLyricsCacheKey,
  getUserLyricsSources,
  isDefaultLyricsSources,
  saveUserLyricsSources,
} from '../lyrics-settings.js';
import {
  fetchCandidateFromProvider,
  resolveLyricsFromPipeline,
  searchAllCandidates,
} from '../lyrics/pipeline.js';
import { parseImportedLyrics } from '../lyrics/lrc.js';
import fs from 'fs';
import path from 'path';

const MAX_INT32 = 2147483647;
const MAX_OFFSET = 10_000_000;
const TRACK_PUBLIC_COLUMNS = `t.id, t.file_name, t.file_size, t.duration, t.title, t.track_number,
  t.disc_number, t.genre, t.year, t.bitrate, t.sample_rate, t.format, t.album_id,
  t.metadata, t.track_artist_credit, t.album_artist_credit, t.composer,
  t.missing_since, t.mtime, t.created_at, t.updated_at`;
const ALBUM_PUBLIC_COLUMNS = `al.id, al.title, al.artist_id, al.year, al.genre, al.cover_path,
  al.disc_count, al.compilation, al.release_key, al.musicbrainz_id, al.created_at`;

function parseIntParam(value, { allowZero = true } = {}) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const str = String(value).trim();
  const re = allowZero ? /^\d+$/ : /^[1-9]\d*$/;
  if (!re.test(str)) return null;
  const num = Number(str);
  return num <= MAX_INT32 ? num : null;
}

function hasInvalidQueryParam(queryObj, keys) {
  for (const key of keys) {
    const val = queryObj?.[key];
    if (val !== undefined && typeof val !== 'string') return key;
  }
  return null;
}

// Credit-only guests must be discoverable even without a solo track or album.
const artistTrackMatch = `(t.artist_id = a.id OR EXISTS (
  SELECT 1 FROM track_credits c WHERE c.track_id = t.id
    AND c.artist_id = a.id AND c.role IN ('artist','albumartist')
))`;

export default async function trackRoutes(fastify) {
  // Enforce the 30-day Spicy Lyrics ToS cache retention limit even for unplayed tracks.
  const purgeExpiredSpicyLyrics = () => {
    query("DELETE FROM track_lyrics WHERE source = 'spicy_lyrics' AND updated_at < NOW() - INTERVAL '30 days'").catch(() => {});
    query(
      `UPDATE user_track_lyrics
       SET synced = NULL, type = NULL, lyrics = NULL, enhanced_lyrics = NULL,
           source = NULL, provider_meta = NULL, manual_override = FALSE, fetched_at = NULL
       WHERE source = 'spicy_lyrics' AND COALESCE(fetched_at, updated_at) < NOW() - INTERVAL '30 days'`
    ).catch(() => {});
  };
  let lyricsPurgeTimer = null;
  fastify.addHook('onListen', async () => {
    purgeExpiredSpicyLyrics();
    lyricsPurgeTimer = setInterval(purgeExpiredSpicyLyrics, 12 * 60 * 60 * 1000);
    lyricsPurgeTimer.unref?.();
  });
  fastify.addHook('onClose', async () => {
    if (lyricsPurgeTimer) clearInterval(lyricsPurgeTimer);
    lyricsPurgeTimer = null;
  });
  fastify.get('/api/tracks', { preHandler: requireAuth }, async (req, reply) => {
    const invalidParam = hasInvalidQueryParam(req.query, ['limit', 'offset', 'sort', 'order', 'artist_id', 'artist', 'album_id', 'genre', 'q']);
    if (invalidParam) {
      return reply.status(400).send({ error: `Invalid ${invalidParam} parameter` });
    }
    const { limit = 50, offset = 0, sort = 'title', order = 'asc', artist_id, artist, album_id, genre, q } = req.query;

    const maxLimit = 200;
    const safeLimit = Math.min(Math.max(1, parseInt(limit, 10) || 50), maxLimit);
    const safeOffset = Math.min(MAX_OFFSET, Math.max(0, parseInt(offset, 10) || 0));
    const userId = req.user?.id || 0;

    const dir = order === 'desc' ? 'DESC' : 'ASC';
    const sortMap = {
      title: `t.title ${dir}`,
      artist: `a.name ${dir}, al.title, t.disc_number, COALESCE(t.track_number, 999), t.file_name`,
      album: `al.title ${dir}, t.disc_number, COALESCE(t.track_number, 999), t.file_name`,
      duration: `t.duration ${dir} NULLS LAST`,
      year: `t.year ${dir} NULLS LAST, t.title ASC`,
      format: `t.format ${dir} NULLS LAST, t.title ASC`,
      created_at: `t.created_at ${dir}`,
      track_number: `t.disc_number, COALESCE(t.track_number, 999) ${dir}, t.file_name`,
      play_count: `COALESCE(uph.user_play_count, 0) ${dir}, COALESCE(t.play_count, 0) ${dir}, t.title ASC`,
      last_played_at: `uph.user_last_played_at ${dir} NULLS LAST, t.last_played_at ${dir} NULLS LAST`,
      global_play_count: `COALESCE(t.play_count, 0) ${dir}, t.title ASC`,
      random: `RANDOM()`,
    };
    const orderClause = `${Object.hasOwn(sortMap, sort) ? sortMap[sort] : 't.title ASC'}, t.id ASC`;

    const conditions = ['t.missing_since IS NULL'];
    if (typeof q === 'string' && q.trim()) {
      if (q.length > 500) return reply.status(400).send({ error: 'Search query too long' });
    }
    if (typeof artist === 'string' && artist.length > 200) {
      return reply.status(400).send({ error: 'Artist filter too long' });
    }
    if (typeof genre === 'string' && genre.length > 200) {
      return reply.status(400).send({ error: 'Genre filter too long' });
    }
    const params = [];

    if (artist_id !== undefined) {
      const parsedArtistId = parseIntParam(artist_id, { allowZero: false });
      if (parsedArtistId === null) {
        return reply.status(400).send({ error: 'Invalid artist_id' });
      }
      params.push(parsedArtistId);
      conditions.push(`t.artist_id = $${params.length}`);
    } else if (artist) {
      params.push(escapeLike(artist));
      conditions.push(`a.name ILIKE $${params.length}`);
    }

    if (album_id !== undefined) {
      const parsedAlbumId = parseIntParam(album_id, { allowZero: false });
      if (parsedAlbumId === null) {
        return reply.status(400).send({ error: 'Invalid album_id' });
      }
      params.push(parsedAlbumId);
      conditions.push(`t.album_id = $${params.length}`);
    }

    if (genre) {
      params.push(`%${escapeLike(genre)}%`);
      conditions.push(`(t.genre ILIKE $${params.length} OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(COALESCE(t.metadata->'genres','[]'::jsonb)) g WHERE g ILIKE $${params.length}))`);
    }

    if (typeof q === 'string' && q.trim()) {
      conditions.push(
        buildSearchPredicate(['t.title', 'COALESCE(t.track_artist_credit, a.name)', 'al.title'], q.trim(), params)
      );
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const limitParamIndex = params.length + 1;
    const offsetParamIndex = params.length + 2;
    const userParamIndex = params.length + 3;
    params.push(safeLimit, safeOffset, userId);

    const { rows } = await query(
      `SELECT t.id, t.file_name, t.duration, t.title, t.track_number,
              t.disc_number, t.genre, t.year, t.bitrate, t.sample_rate, t.format, t.file_size, t.metadata, t.album_artist_credit,
              (t.missing_since IS NULL) AS available,
              COALESCE(uph.user_play_count, 0)::int as play_count,
              uph.user_last_played_at as last_played_at,
              COALESCE(t.play_count, 0)::int as global_play_count,
              t.last_played_at as global_last_played_at,
              COALESCE(t.track_artist_credit, a.name) as artist, a.name as primary_artist, a.id as artist_id,
              al.title as album, al.id as album_id,
              al.cover_path as album_cover_path,
              COALESCE(t.cover_path, al.cover_path) as cover_path
       FROM tracks t
       LEFT JOIN artists a ON t.artist_id = a.id
       LEFT JOIN albums al ON t.album_id = al.id
       LEFT JOIN (
         SELECT track_id, COUNT(*)::int as user_play_count, MAX(played_at) as user_last_played_at
         FROM play_history WHERE user_id = $${userParamIndex} GROUP BY track_id
       ) uph ON uph.track_id = t.id
       ${whereClause}
       ORDER BY ${orderClause}
       LIMIT $${limitParamIndex} OFFSET $${offsetParamIndex}`,
      params
    );

    const countResult = await query(
      `SELECT COUNT(*) FROM tracks t
       LEFT JOIN artists a ON t.artist_id = a.id
       LEFT JOIN albums al ON t.album_id = al.id
       ${whereClause}`,
      params.slice(0, -3)
    );
    const total = parseInt(countResult.rows[0].count, 10);

    return { tracks: rows, total };
  });

  // Personal listening events, including repeated plays of the same track.
  fastify.get('/api/history', { preHandler: requireAuth }, async (req) => {
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 50));
    const offset = Math.min(MAX_OFFSET, Math.max(0, parseInt(req.query.offset, 10) || 0));
    const userId = req.user.id;
    const { rows } = await query(
      `SELECT ph.id AS history_id, ph.played_at, t.id, t.title, t.file_name,
              t.duration, t.format, t.track_number, t.year,
              (t.missing_since IS NULL) AS available,
              COALESCE(t.track_artist_credit, a.name) AS artist, a.id AS artist_id,
              al.title AS album, al.id AS album_id,
              al.cover_path AS album_cover_path,
              COALESCE(t.cover_path, al.cover_path) AS cover_path
       FROM play_history ph
       JOIN tracks t ON t.id = ph.track_id
       LEFT JOIN artists a ON a.id = t.artist_id
       LEFT JOIN albums al ON al.id = t.album_id
       WHERE ph.user_id = $1
       ORDER BY ph.played_at DESC, ph.id DESC LIMIT $2 OFFSET $3`,
      [userId, limit, offset]
    );
    const count = await query('SELECT COUNT(*) FROM play_history WHERE user_id = $1', [userId]);
    return { tracks: rows, total: Number(count.rows[0].count) };
  });

  fastify.get('/api/tracks/:id', { preHandler: requireAuth }, async (req, reply) => {
    const trackId = parseIntParam(req.params.id);
    if (trackId === null) {
      return reply.status(400).send({ error: 'Invalid track ID' });
    }
    const userId = req.user?.id || 0;
    const { rows } = await query(
      `SELECT ${TRACK_PUBLIC_COLUMNS},
              (t.missing_since IS NULL) AS available,
              COALESCE(uph.user_play_count, 0)::int as play_count,
              uph.user_last_played_at as last_played_at,
              COALESCE(t.play_count, 0)::int as global_play_count,
              t.last_played_at as global_last_played_at,
              COALESCE(t.track_artist_credit, a.name) as artist, a.name as primary_artist, a.id as artist_id, al.title as album,
              al.cover_path as album_cover_path,
              COALESCE(t.cover_path, al.cover_path) as cover_path
       FROM tracks t
       LEFT JOIN artists a ON t.artist_id = a.id
       LEFT JOIN albums al ON t.album_id = al.id
       LEFT JOIN (
         SELECT track_id, COUNT(*)::int as user_play_count, MAX(played_at) as user_last_played_at
         FROM play_history WHERE user_id = $2 GROUP BY track_id
       ) uph ON uph.track_id = t.id
       WHERE t.id = $1`,
      [trackId, userId]
    );

    if (rows.length === 0) {
      return reply.status(404).send({ error: 'Track not found' });
    }

    return rows[0];
  });

  fastify.get('/api/albums', { preHandler: requireAuth }, async (req, reply) => {
    const invalidParam = hasInvalidQueryParam(req.query, ['limit', 'offset', 'sort', 'order', 'q', 'genre', 'year', 'all', 'artist_id', 'exclude_id']);
    if (invalidParam) {
      return reply.status(400).send({ error: `Invalid ${invalidParam} parameter` });
    }
    const userId = req.user?.id || 0;
    const { limit, offset, sort, order, q, genre, year, all, artist_id, exclude_id } = req.query;
    const isAll = all === 'true' || all === '1';
    const safeLimit = isAll ? 5000 : Math.min(200, Math.max(1, parseInt(limit, 10) || 50));
    const safeOffset = isAll ? 0 : Math.min(MAX_OFFSET, Math.max(0, parseInt(offset, 10) || 0));

    if (typeof q === 'string' && q.length > 500) {
      return reply.status(400).send({ error: 'Search query too long' });
    }
    if (typeof genre === 'string' && genre.length > 200) {
      return reply.status(400).send({ error: 'Genre filter too long' });
    }

    const conditions = [
      'EXISTS (SELECT 1 FROM tracks t WHERE t.album_id = al.id AND t.missing_since IS NULL)',
    ];
    const params = [];

    for (const [name, value, column, operator] of [
      ['artist_id', artist_id, 'al.artist_id', '='],
      ['exclude_id', exclude_id, 'al.id', '<>'],
    ]) {
      if (value === undefined) continue;
      if (!/^[1-9]\d*$/.test(String(value)) || Number(value) > 2147483647) {
        return reply.code(400).send({ error: `Invalid ${name}` });
      }
      params.push(Number(value));
      conditions.push(`${column} ${operator} $${params.length}`);
    }

    if (typeof q === 'string' && q.trim()) {
      conditions.push(buildSearchPredicate(['al.title', 'a.name'], q.trim(), params));
    }

    if (typeof genre === 'string' && genre.trim() && genre !== 'all') {
      params.push(`%${escapeLike(genre.trim())}%`);
      const n = params.length;
      conditions.push(
        `(al.genre ILIKE $${n} OR EXISTS (SELECT 1 FROM tracks gt WHERE gt.album_id = al.id AND gt.missing_since IS NULL AND (gt.genre ILIKE $${n} OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(COALESCE(gt.metadata->'genres','[]'::jsonb)) gg WHERE gg ILIKE $${n}))))`
      );
    }

    if (year && year !== 'all') {
      const yVal = parseIntParam(year, { allowZero: true });
      if (yVal === null || yVal > 9999) {
        return reply.status(400).send({ error: 'Invalid year' });
      }
      params.push(yVal);
      conditions.push(`al.year = $${params.length}`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    let sortClause = 'al.title ASC, al.id ASC';
    const sortDir = (order || '').toLowerCase() === 'desc' ? 'DESC' : 'ASC';
    const descDefaultDir = (order || 'desc').toLowerCase() === 'asc' ? 'ASC' : 'DESC';
    if (sort === 'title_asc' || (sort === 'title' && sortDir === 'ASC')) {
      sortClause = 'al.title ASC, al.id ASC';
    } else if (sort === 'title_desc' || (sort === 'title' && sortDir === 'DESC')) {
      sortClause = 'al.title DESC, al.id ASC';
    } else if (sort === 'year_desc' || (sort === 'year' && sortDir === 'DESC')) {
      sortClause = 'al.year DESC NULLS LAST, al.title ASC, al.id ASC';
    } else if (sort === 'year_asc' || (sort === 'year' && sortDir === 'ASC')) {
      sortClause = 'al.year ASC NULLS LAST, al.title ASC, al.id ASC';
    } else if (sort === 'duration') {
      sortClause = `ts.duration ${sortDir} NULLS LAST, al.id ASC`;
    } else if (sort === 'play_count') {
      sortClause = `COALESCE(ups.play_count, 0) ${sortDir}, COALESCE(ts.global_play_count, 0) ${sortDir}, al.id ASC`;
    } else if (sort === 'created_at') {
      sortClause = `al.created_at ${descDefaultDir} NULLS LAST, al.id ${descDefaultDir}`;
    } else if (sort === 'recent') {
      sortClause = `ups.last_played_at ${descDefaultDir} NULLS LAST, ts.global_last_played_at ${descDefaultDir} NULLS LAST, al.id ${descDefaultDir}`;
    }

    const userParamIndex = params.length + 1;
    const limitParamIndex = params.length + 2;
    const offsetParamIndex = params.length + 3;
    params.push(userId, safeLimit, safeOffset);

    const { rows } = await query(
      `SELECT ${ALBUM_PUBLIC_COLUMNS}, a.name as artist, a.id as artist_id,
              COALESCE(ts.track_count, 0)::int as track_count,
              COALESCE(ts.duration, 0)::real as duration,
              ups.last_played_at,
              COALESCE(ups.play_count, 0)::int as play_count,
              ts.global_last_played_at,
              COALESCE(ts.global_play_count, 0)::int as global_play_count
       FROM albums al
       LEFT JOIN artists a ON al.artist_id = a.id
       LEFT JOIN (
         SELECT album_id,
                COUNT(*) as track_count,
                SUM(duration) as duration,
                MAX(last_played_at) as global_last_played_at,
                SUM(play_count) as global_play_count
         FROM tracks
         WHERE album_id IS NOT NULL AND missing_since IS NULL
         GROUP BY album_id
       ) ts ON ts.album_id = al.id
       LEFT JOIN (
         SELECT t.album_id,
                COUNT(ph.id)::int as play_count,
                MAX(ph.played_at) as last_played_at
         FROM play_history ph
         JOIN tracks t ON ph.track_id = t.id
         WHERE ph.user_id = $${userParamIndex} AND t.album_id IS NOT NULL AND t.missing_since IS NULL
         GROUP BY t.album_id
       ) ups ON ups.album_id = al.id
       ${whereClause}
       ORDER BY ${sortClause}
       LIMIT $${limitParamIndex} OFFSET $${offsetParamIndex}`,
      params
    );

    const countResult = await query(
      `SELECT COUNT(*) FROM albums al
       LEFT JOIN artists a ON al.artist_id = a.id
       ${whereClause}`,
      params.slice(0, -3)
    );
    const total = parseInt(countResult.rows[0].count, 10);

    return { albums: rows, total };
  });

  fastify.get('/api/albums/:id', { preHandler: requireAuth }, async (req, reply) => {
    const albumId = parseIntParam(req.params.id);
    if (albumId === null) {
      return reply.status(400).send({ error: 'Invalid album ID' });
    }
    const { rows } = await query(
      `SELECT ${TRACK_PUBLIC_COLUMNS},
              (t.missing_since IS NULL) AS available,
              COALESCE(t.track_artist_credit, a.name) as artist,
              a.name as primary_artist,
              a.id as artist_id,
              al.title as album,
              al.artist_id as album_artist_id,
              al_a.name as album_artist,
              al.cover_path as album_cover_path,
              COALESCE(t.cover_path, al.cover_path) as cover_path
       FROM tracks t
       LEFT JOIN artists a ON t.artist_id = a.id
       LEFT JOIN albums al ON t.album_id = al.id
       LEFT JOIN artists al_a ON al.artist_id = al_a.id
       WHERE t.album_id = $1 AND t.missing_since IS NULL
       ORDER BY t.disc_number, COALESCE(t.track_number, 999), t.file_name`,
      [albumId]
    );
    return rows;
  });

  fastify.get('/api/artists', { preHandler: requireAuth }, async (req, reply) => {
    const invalidParam = hasInvalidQueryParam(req.query, ['limit', 'offset', 'sort', 'order', 'q', 'all']);
    if (invalidParam) {
      return reply.status(400).send({ error: `Invalid ${invalidParam} parameter` });
    }
    const { limit, offset, sort, order, q, all } = req.query;
    const isAll = all === 'true' || all === '1';
    const safeLimit = isAll ? 5000 : Math.min(200, Math.max(1, parseInt(limit, 10) || 50));
    const safeOffset = isAll ? 0 : Math.min(MAX_OFFSET, Math.max(0, parseInt(offset, 10) || 0));

    if (typeof q === 'string' && q.length > 500) {
      return reply.status(400).send({ error: 'Search query too long' });
    }

    const conditions = [
      "a.name NOT LIKE '%,%'",
      `(
        EXISTS (SELECT 1 FROM tracks t WHERE ${artistTrackMatch} AND t.missing_since IS NULL)
        OR EXISTS (SELECT 1 FROM albums al WHERE al.artist_id = a.id AND EXISTS (SELECT 1 FROM tracks t WHERE t.album_id = al.id AND t.missing_since IS NULL))
      )`,
    ];
    const params = [];

    if (typeof q === 'string' && q.trim()) {
      conditions.push(buildSearchPredicate(['a.name'], q.trim(), params));
    }

    const whereClause = `WHERE ${conditions.join(' AND ')}`;
    const sortDir = (order || 'asc').toLowerCase() === 'desc' ? 'DESC' : 'ASC';
    let sortCol = 'a.name';
    if (sort === 'track_count') sortCol = 'track_count';
    else if (sort === 'album_count') sortCol = 'album_count';

    params.push(safeLimit, safeOffset);
    const limitIdx = params.length - 1;
    const offsetIdx = params.length;

    const { rows } = await query(
      `SELECT a.*,
              COALESCE(ts.track_count, 0)::int as track_count,
              COALESCE(ac.album_count, 0)::int as album_count
       FROM artists a
       LEFT JOIN (
         SELECT artist_id, COUNT(DISTINCT track_id) AS track_count
         FROM (
           SELECT t.artist_id, t.id AS track_id
           FROM tracks t
           WHERE t.artist_id IS NOT NULL AND t.missing_since IS NULL
           UNION ALL
           SELECT c.artist_id, c.track_id
           FROM track_credits c
           JOIN tracks t ON t.id = c.track_id
           WHERE c.role IN ('artist', 'albumartist') AND t.missing_since IS NULL
         ) tc
         GROUP BY artist_id
       ) ts ON ts.artist_id = a.id
       LEFT JOIN (
         SELECT al.artist_id, COUNT(*) AS album_count
         FROM albums al
         WHERE al.artist_id IS NOT NULL
           AND EXISTS (SELECT 1 FROM tracks t WHERE t.album_id = al.id AND t.missing_since IS NULL)
         GROUP BY al.artist_id
       ) ac ON ac.artist_id = a.id
       ${whereClause}
       ORDER BY ${sortCol} ${sortDir}, a.id ASC
       LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
      params
    );

    const countRes = await query(
      `SELECT COUNT(*) FROM artists a ${whereClause}`,
      params.slice(0, -2)
    );
    const total = parseInt(countRes.rows[0].count, 10);

    return { artists: rows, total };
  });

  fastify.get('/api/artists/by-name', { preHandler: requireAuth }, async (req, reply) => {
    const { name } = req.query;
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 500) {
      return reply.status(400).send({ error: 'Valid artist name required' });
    }

    const trimmed = name.trim();
    let artistRes = await query(
      `SELECT a.*,
              (SELECT COUNT(*) FROM tracks t WHERE t.artist_id = a.id AND t.missing_since IS NULL) as track_count,
              (SELECT COUNT(*) FROM albums al WHERE al.artist_id = a.id AND EXISTS (SELECT 1 FROM tracks t WHERE t.album_id = al.id AND t.missing_since IS NULL)) as album_count
       FROM artists a
       WHERE LOWER(a.name) = LOWER($1)
       LIMIT 1`,
      [trimmed]
    );

    let artist = artistRes.rows[0];

    const userId = req.user?.id || 0;
    const tracksRes = await query(
      `SELECT t.id, t.file_name, t.duration, t.title, t.track_number,
              t.disc_number, t.genre, t.year, t.bitrate, t.sample_rate, t.format, t.file_size, t.metadata, t.album_artist_credit,
              (t.missing_since IS NULL) AS available,
              COALESCE(uph.user_play_count, 0)::int as play_count,
              uph.user_last_played_at as last_played_at,
              COALESCE(t.play_count, 0)::int as global_play_count,
              t.last_played_at as global_last_played_at,
              COALESCE(t.track_artist_credit, a.name) as artist, a.name as primary_artist, a.id as artist_id,
              al.title as album, al.id as album_id,
              al.cover_path as album_cover_path,
              COALESCE(t.cover_path, al.cover_path) as cover_path
       FROM tracks t
       LEFT JOIN artists a ON t.artist_id = a.id
       LEFT JOIN albums al ON t.album_id = al.id
       LEFT JOIN (
         SELECT track_id, COUNT(*)::int as user_play_count, MAX(played_at) as user_last_played_at
         FROM play_history WHERE user_id = $3 GROUP BY track_id
       ) uph ON uph.track_id = t.id
       WHERE (LOWER(a.name) = LOWER($1) OR LOWER(t.album_artist_credit)=LOWER($1) OR EXISTS (SELECT 1 FROM track_credits c JOIN artists ca ON ca.id=c.artist_id WHERE c.track_id=t.id AND c.role IN ('artist','albumartist') AND LOWER(ca.name)=LOWER($2)) OR ((LOWER(COALESCE(a.name,'')) <> LOWER(COALESCE(t.track_artist_credit,''))
             OR (t.album_artist_credit IS NOT NULL AND LOWER(BTRIM(split_part(t.track_artist_credit, ',', 1)))=LOWER(t.album_artist_credit)
                 AND LOWER(t.album_artist_credit)<>LOWER(t.track_artist_credit)))
           AND EXISTS (SELECT 1 FROM regexp_split_to_table(t.track_artist_credit, '[,;]|[[:space:]]+(feat[.]?|ft[.]?|featuring|vs[.]?)[[:space:]]+', 'i') credit WHERE LOWER(BTRIM(credit))=LOWER($2))))
         AND t.missing_since IS NULL
       ORDER BY al.year DESC NULLS LAST, al.title ASC, t.disc_number ASC, COALESCE(t.track_number, 999) ASC, t.file_name ASC`,
      [trimmed, trimmed, userId]
    );

    if (!artist && tracksRes.rows.length === 0) {
      return reply.status(404).send({ error: 'Artist not found' });
    }

    if (!artist) {
      // Extract canonical capitalization from existing credits without mutating DB on GET.
      let canonicalName = trimmed;
      const lowerTrimmed = trimmed.toLowerCase();
      for (const row of tracksRes.rows) {
        const creditParts = String(row.artist || '').split(/[,;]|\s+(?:feat\.?|ft\.?|featuring|vs\.?)\s+/i);
        const match = creditParts.map((p) => p.trim()).find((p) => p.toLowerCase() === lowerTrimmed);
        if (match) {
          canonicalName = match;
          break;
        }
      }
      artist = {
        id: null,
        name: canonicalName,
        track_count: tracksRes.rows.length,
        album_count: new Set(tracksRes.rows.map((r) => r.album_id).filter(Boolean)).size,
      };
    }

    const trackAlbumIds = [...new Set(tracksRes.rows.map((r) => r.album_id).filter(Boolean))];
    const albumsRes = await query(
      `SELECT ${ALBUM_PUBLIC_COLUMNS}, a.name as artist, a.id as artist_id,
              ($1::int IS NOT NULL AND (al.artist_id = $1::int OR EXISTS (
                SELECT 1 FROM track_credits c JOIN tracks member ON member.id = c.track_id
                WHERE member.album_id = al.id AND c.artist_id = $1::int AND c.role = 'albumartist' AND member.missing_since IS NULL
              ))) as is_primary_album,
              COALESCE(ts.track_count, 0)::int as track_count,
              COALESCE(ts.duration, 0)::real as duration
       FROM albums al
       LEFT JOIN artists a ON al.artist_id = a.id
       LEFT JOIN (
         SELECT album_id, COUNT(*) as track_count, COALESCE(SUM(duration), 0) as duration
         FROM tracks
         WHERE missing_since IS NULL AND album_id IS NOT NULL
         GROUP BY album_id
       ) ts ON ts.album_id = al.id
       WHERE (($1::int IS NOT NULL AND al.artist_id = $1::int) OR al.id = ANY($2::int[]))
         AND COALESCE(ts.track_count, 0) > 0
       ORDER BY ($1::int IS NOT NULL AND al.artist_id = $1::int) DESC, al.year DESC NULLS LAST, al.title ASC`,
      [artist.id, trackAlbumIds.length > 0 ? trackAlbumIds : [-1]]
    );

    return {
      artist: { ...artist, track_count: tracksRes.rows.length, album_count: albumsRes.rows.filter(a => a.is_primary_album).length },
      albums: albumsRes.rows,
      tracks: tracksRes.rows,
    };
  });

  fastify.get('/api/artists/:id', { preHandler: requireAuth }, async (req, reply) => {
    const artistId = parseIntParam(req.params.id);
    if (artistId === null) {
      return reply.status(400).send({ error: 'Invalid artist ID' });
    }

    const artistRes = await query(
      `SELECT a.*,
              (SELECT COUNT(*) FROM tracks t WHERE t.artist_id = a.id AND t.missing_since IS NULL) as track_count,
              (SELECT COUNT(*) FROM albums al WHERE al.artist_id = a.id AND EXISTS (SELECT 1 FROM tracks t WHERE t.album_id = al.id AND t.missing_since IS NULL)) as album_count
       FROM artists a
       WHERE a.id = $1`,
      [artistId]
    );

    const artist = artistRes.rows[0];
    if (!artist) {
      return reply.status(404).send({ error: 'Artist not found' });
    }

    const userId = req.user?.id || 0;
    const tracksRes = await query(
      `SELECT t.id, t.file_name, t.duration, t.title, t.track_number,
              t.disc_number, t.genre, t.year, t.bitrate, t.sample_rate, t.format, t.file_size, t.metadata, t.album_artist_credit,
              (t.missing_since IS NULL) AS available,
              COALESCE(uph.user_play_count, 0)::int as play_count,
              uph.user_last_played_at as last_played_at,
              COALESCE(t.play_count, 0)::int as global_play_count,
              t.last_played_at as global_last_played_at,
              COALESCE(t.track_artist_credit, a.name) as artist, a.name as primary_artist, a.id as artist_id,
              al.title as album, al.id as album_id,
              al.cover_path as album_cover_path,
              COALESCE(t.cover_path, al.cover_path) as cover_path
       FROM tracks t
       LEFT JOIN artists a ON t.artist_id = a.id
       LEFT JOIN albums al ON t.album_id = al.id
       LEFT JOIN (
         SELECT track_id, COUNT(*)::int as user_play_count, MAX(played_at) as user_last_played_at
         FROM play_history WHERE user_id = $3 GROUP BY track_id
       ) uph ON uph.track_id = t.id
       WHERE (t.artist_id = $1 OR al.artist_id=$1 OR EXISTS (SELECT 1 FROM track_credits c JOIN artists ca ON ca.id=c.artist_id WHERE c.track_id=t.id AND c.role IN ('artist','albumartist') AND LOWER(ca.name)=LOWER($2)) OR ((LOWER(COALESCE(a.name,'')) <> LOWER(COALESCE(t.track_artist_credit,''))
             OR (t.album_artist_credit IS NOT NULL AND LOWER(BTRIM(split_part(t.track_artist_credit, ',', 1)))=LOWER(t.album_artist_credit)
                 AND LOWER(t.album_artist_credit)<>LOWER(t.track_artist_credit)))
           AND EXISTS (SELECT 1 FROM regexp_split_to_table(t.track_artist_credit, '[,;]|[[:space:]]+(feat[.]?|ft[.]?|featuring|vs[.]?)[[:space:]]+', 'i') credit WHERE LOWER(BTRIM(credit))=LOWER($2))))
         AND t.missing_since IS NULL
       ORDER BY al.year DESC NULLS LAST, al.title ASC, t.disc_number ASC, COALESCE(t.track_number, 999) ASC, t.file_name ASC`,
      [artistId, artist.name, userId]
    );

    const trackAlbumIds = [...new Set(tracksRes.rows.map((r) => r.album_id).filter(Boolean))];
    const albumsRes = await query(
      `SELECT ${ALBUM_PUBLIC_COLUMNS}, a.name as artist, a.id as artist_id,
              (al.artist_id = $1 OR EXISTS (SELECT 1 FROM track_credits c JOIN tracks member ON member.id=c.track_id WHERE member.album_id=al.id AND c.artist_id=$1 AND c.role='albumartist' AND member.missing_since IS NULL)) as is_primary_album,
              COALESCE(ts.track_count, 0)::int as track_count,
              COALESCE(ts.duration, 0)::real as duration
       FROM albums al
       LEFT JOIN artists a ON al.artist_id = a.id
       LEFT JOIN (
         SELECT album_id, COUNT(*) as track_count, COALESCE(SUM(duration), 0) as duration
         FROM tracks
         WHERE missing_since IS NULL AND album_id IS NOT NULL
         GROUP BY album_id
       ) ts ON ts.album_id = al.id
       WHERE (al.artist_id = $1 OR al.id = ANY($2::int[]))
         AND COALESCE(ts.track_count, 0) > 0
       ORDER BY (al.artist_id = $1) DESC, al.year DESC NULLS LAST, al.title ASC`,
      [artistId, trackAlbumIds.length > 0 ? trackAlbumIds : [-1]]
    );

    return {
      artist: { ...artist, track_count: tracksRes.rows.length, album_count: albumsRes.rows.filter(a => a.is_primary_album).length },
      albums: albumsRes.rows,
      tracks: tracksRes.rows,
    };
  });

  fastify.get('/api/search', { preHandler: requireAuth }, async (req, reply) => {
    const invalidParam = hasInvalidQueryParam(req.query, ['q', 'limit']);
    if (invalidParam) {
      return reply.status(400).send({ error: `Invalid ${invalidParam} parameter` });
    }
    const { q, limit = 30 } = req.query;
    const cleanQ = String(q || '').trim().slice(0, 100);
    if (!cleanQ) return { tracks: [], albums: [], artists: [] };

    const safeLimit = Math.min(Math.max(1, parseInt(limit, 10) || 30), 100);

    const trackParams = [];
    const trackWhere = buildSearchPredicate(['t.title', 'a.name', 't.track_artist_credit', 'al.title', 't.genre'], cleanQ, trackParams);
    const trackRank = buildSearchRank('t.title', cleanQ, trackParams);
    trackParams.push(safeLimit);
    const tracks = await query(
      `SELECT t.id, t.title, t.file_name, t.duration, t.track_number, t.format,
              (t.missing_since IS NULL) AS available,
              COALESCE(t.play_count, 0)::int as play_count,
              COALESCE(t.track_artist_credit, a.name) as artist, a.name as primary_artist, a.id as artist_id, al.title as album, al.id as album_id,
              al.cover_path as album_cover_path,
              COALESCE(t.cover_path, al.cover_path) as cover_path
       FROM tracks t
       LEFT JOIN artists a ON t.artist_id = a.id
       LEFT JOIN albums al ON t.album_id = al.id
       WHERE ${trackWhere}
         AND t.missing_since IS NULL
       ORDER BY ${trackRank}, COALESCE(t.play_count, 0) DESC, t.title ASC, t.id ASC
       LIMIT $${trackParams.length}`,
      trackParams
    );

    const albumParams = [];
    const albumWhere = buildSearchPredicate(['al.title', 'a.name', 'al.genre'], cleanQ, albumParams);
    const albumRank = buildSearchRank('al.title', cleanQ, albumParams);
    albumParams.push(safeLimit);
    const albums = await query(
      `SELECT ${ALBUM_PUBLIC_COLUMNS}, a.name as artist, al.artist_id
       FROM albums al
       LEFT JOIN artists a ON al.artist_id = a.id
       WHERE ${albumWhere}
         AND EXISTS (SELECT 1 FROM tracks t WHERE t.album_id = al.id AND t.missing_since IS NULL)
       ORDER BY ${albumRank}, al.title ASC, al.id ASC
       LIMIT $${albumParams.length}`,
      albumParams
    );

    const artistParams = [];
    const artistWhere = buildSearchPredicate(['a.name'], cleanQ, artistParams);
    const artistRank = buildSearchRank('a.name', cleanQ, artistParams);
    artistParams.push(safeLimit);
    const artists = await query(
      `SELECT a.*,
              COALESCE(ts.track_count, 0)::int as track_count,
              COALESCE(ac.album_count, 0)::int as album_count
       FROM artists a
       LEFT JOIN (
         SELECT artist_id, COUNT(DISTINCT track_id) AS track_count
         FROM (
           SELECT t.artist_id, t.id AS track_id
           FROM tracks t
           WHERE t.artist_id IS NOT NULL AND t.missing_since IS NULL
           UNION ALL
           SELECT c.artist_id, c.track_id
           FROM track_credits c
           JOIN tracks t ON t.id = c.track_id
           WHERE c.role IN ('artist', 'albumartist') AND t.missing_since IS NULL
         ) tc
         GROUP BY artist_id
       ) ts ON ts.artist_id = a.id
       LEFT JOIN (
         SELECT al.artist_id, COUNT(*) AS album_count
         FROM albums al
         WHERE al.artist_id IS NOT NULL
           AND EXISTS (SELECT 1 FROM tracks t WHERE t.album_id = al.id AND t.missing_since IS NULL)
         GROUP BY al.artist_id
       ) ac ON ac.artist_id = a.id
       WHERE ${artistWhere}
         AND a.name NOT LIKE '%,%'
         AND (COALESCE(ts.track_count, 0) > 0 OR COALESCE(ac.album_count, 0) > 0)
       ORDER BY ${artistRank}, a.name ASC, a.id ASC
       LIMIT $${artistParams.length}`,
      artistParams
    );

    return {
      tracks: tracks.rows,
      albums: albums.rows,
      artists: artists.rows,
    };
  });

  // ---- Favorites IDs (Fast lookup for starred indicators) ----
  fastify.get('/api/favorites/ids', { preHandler: requireAuth }, async (req) => {
    const userId = req.user.id;
    const [tracks, albums, artists] = await Promise.all([
      query('SELECT track_id FROM user_starred_tracks WHERE user_id = $1 ORDER BY track_id ASC', [userId]),
      query('SELECT album_id FROM user_starred_albums WHERE user_id = $1 ORDER BY album_id ASC', [userId]),
      query('SELECT artist_id FROM user_starred_artists WHERE user_id = $1 ORDER BY artist_id ASC', [userId]),
    ]);
    return {
      track_ids: tracks.rows.map((r) => r.track_id),
      album_ids: albums.rows.map((r) => r.album_id),
      artist_ids: artists.rows.map((r) => r.artist_id),
    };
  });

  // ---- Favorites ----
  fastify.get('/api/favorites', { preHandler: requireAuth }, async (req, reply) => {
    const invalidParam = hasInvalidQueryParam(req.query, ['type', 'limit', 'offset', 'sort', 'order', 'q', 'all', 'ids_only']);
    if (invalidParam) {
      return reply.status(400).send({ error: `Invalid ${invalidParam} parameter` });
    }
    const userId = req.user.id;
    const { type = 'all', limit, offset, sort, order, q, all, ids_only } = req.query;

    if (ids_only === 'true' || ids_only === '1') {
      const [trIds, alIds, arIds] = await Promise.all([
        query('SELECT track_id FROM user_starred_tracks WHERE user_id = $1', [userId]),
        query('SELECT album_id FROM user_starred_albums WHERE user_id = $1', [userId]),
        query('SELECT artist_id FROM user_starred_artists WHERE user_id = $1', [userId]),
      ]);
      return {
        track_ids: trIds.rows.map((r) => r.track_id),
        album_ids: alIds.rows.map((r) => r.album_id),
        artist_ids: arIds.rows.map((r) => r.artist_id),
      };
    }

    const isAll = all === 'true' || all === '1';
    const safeLimit = isAll ? 10000 : Math.min(200, Math.max(1, parseInt(limit, 10) || 50));
    const safeOffset = isAll ? 0 : Math.min(MAX_OFFSET, Math.max(0, parseInt(offset, 10) || 0));
    const sortDir = (order || '').toLowerCase() === 'asc' ? 'ASC' : 'DESC';

    if (typeof q === 'string' && q.length > 500) {
      return reply.status(400).send({ error: 'Search query too long' });
    }

    // Tracks only
    if (type === 'tracks') {
      const conditions = ['st.user_id = $1'];
      const params = [userId];
      if (typeof q === 'string' && q.trim()) {
        conditions.push(
          buildSearchPredicate(['t.title', 'COALESCE(t.track_artist_credit, a.name)', 'al.title'], q.trim(), params)
        );
      }
      const whereClause = `WHERE ${conditions.join(' AND ')}`;
      const sortCol = sort === 'title' ? `t.title ${sortDir}, t.id ASC` : `st.created_at ${sortDir}, t.id ASC`;

      params.push(safeLimit, safeOffset);
      const limitIdx = params.length - 1;
      const offsetIdx = params.length;

      const { rows } = await query(
        `SELECT t.id, t.file_name, t.duration, t.title, t.track_number,
                t.disc_number, t.genre, t.year, t.bitrate, t.sample_rate, t.format,
                (t.missing_since IS NULL) AS available,
                COALESCE(t.track_artist_credit, a.name) as artist, a.name as primary_artist, a.id as artist_id,
                al.title as album, al.id as album_id,
                al.cover_path as album_cover_path,
                COALESCE(t.cover_path, al.cover_path) as cover_path,
                true as is_favorite
         FROM user_starred_tracks st
         JOIN tracks t ON st.track_id = t.id
         LEFT JOIN artists a ON t.artist_id = a.id
         LEFT JOIN albums al ON t.album_id = al.id
         ${whereClause}
         ORDER BY ${sortCol}
         LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
        params
      );

      const countRes = await query(
        `SELECT COUNT(*) FROM user_starred_tracks st
         JOIN tracks t ON st.track_id = t.id
         LEFT JOIN artists a ON t.artist_id = a.id
         LEFT JOIN albums al ON t.album_id = al.id
         ${whereClause}`,
        params.slice(0, -2)
      );
      const total = parseInt(countRes.rows[0].count, 10);
      return { tracks: rows, total, limit: safeLimit, offset: safeOffset };
    }

    // Albums only
    if (type === 'albums') {
      const conditions = ['sa.user_id = $1'];
      const params = [userId];
      if (typeof q === 'string' && q.trim()) {
        conditions.push(buildSearchPredicate(['al.title', 'a.name'], q.trim(), params));
      }
      const whereClause = `WHERE ${conditions.join(' AND ')}`;
      const sortCol = sort === 'title' ? `al.title ${sortDir}, al.id ASC` : `sa.created_at ${sortDir}, al.id ASC`;

      params.push(safeLimit, safeOffset);
      const limitIdx = params.length - 1;
      const offsetIdx = params.length;

      const { rows } = await query(
        `SELECT ${ALBUM_PUBLIC_COLUMNS}, a.name as artist, al.artist_id,
                COALESCE(ts.track_count, 0)::int as track_count,
                COALESCE(ts.duration, 0)::real as duration,
                true as is_favorite
         FROM user_starred_albums sa
         JOIN albums al ON sa.album_id = al.id
         LEFT JOIN artists a ON al.artist_id = a.id
         LEFT JOIN (
           SELECT album_id, COUNT(*) as track_count, COALESCE(SUM(duration), 0) as duration
           FROM tracks
           WHERE missing_since IS NULL AND album_id IS NOT NULL
           GROUP BY album_id
         ) ts ON ts.album_id = al.id
         ${whereClause}
         ORDER BY ${sortCol}
         LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
        params
      );

      const countRes = await query(
        `SELECT COUNT(*) FROM user_starred_albums sa
         JOIN albums al ON sa.album_id = al.id
         LEFT JOIN artists a ON al.artist_id = a.id
         ${whereClause}`,
        params.slice(0, -2)
      );
      const total = parseInt(countRes.rows[0].count, 10);
      return { albums: rows, total, limit: safeLimit, offset: safeOffset };
    }

    // Artists only
    if (type === 'artists') {
      const conditions = ['sa.user_id = $1'];
      const params = [userId];
      if (typeof q === 'string' && q.trim()) {
        conditions.push(buildSearchPredicate(['a.name'], q.trim(), params));
      }
      const whereClause = `WHERE ${conditions.join(' AND ')}`;
      const sortCol = sort === 'name' ? `a.name ${sortDir}, a.id ASC` : `sa.created_at ${sortDir}, a.id ASC`;

      params.push(safeLimit, safeOffset);
      const limitIdx = params.length - 1;
      const offsetIdx = params.length;

      const { rows } = await query(
        `SELECT a.*,
                COALESCE(ts.track_count, 0)::int as track_count,
                COALESCE(ac.album_count, 0)::int as album_count,
                true as is_favorite
         FROM user_starred_artists sa
         JOIN artists a ON sa.artist_id = a.id
         LEFT JOIN (
           SELECT artist_id, COUNT(DISTINCT track_id) as track_count
           FROM (
             SELECT t.artist_id, t.id AS track_id
             FROM tracks t
             WHERE t.artist_id IS NOT NULL AND t.missing_since IS NULL
             UNION ALL
             SELECT c.artist_id, c.track_id
             FROM track_credits c
             JOIN tracks t ON t.id = c.track_id
             WHERE c.role IN ('artist', 'albumartist') AND t.missing_since IS NULL
           ) tc
           GROUP BY artist_id
         ) ts ON ts.artist_id = a.id
         LEFT JOIN (
           SELECT al.artist_id, COUNT(*) as album_count
           FROM albums al
           WHERE al.artist_id IS NOT NULL
             AND EXISTS (SELECT 1 FROM tracks t WHERE t.album_id = al.id AND t.missing_since IS NULL)
           GROUP BY al.artist_id
         ) ac ON ac.artist_id = a.id
         ${whereClause}
         ORDER BY ${sortCol}
         LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
        params
      );

      const countRes = await query(
        `SELECT COUNT(*) FROM user_starred_artists sa
         JOIN artists a ON sa.artist_id = a.id
         ${whereClause}`,
        params.slice(0, -2)
      );
      const total = parseInt(countRes.rows[0].count, 10);
      return { artists: rows, total, limit: safeLimit, offset: safeOffset };
    }

    // type === 'all' (default)
    const [tracksCountRes, albumsCountRes, artistsCountRes] = await Promise.all([
      query('SELECT COUNT(*) FROM user_starred_tracks WHERE user_id = $1', [userId]),
      query('SELECT COUNT(*) FROM user_starred_albums WHERE user_id = $1', [userId]),
      query('SELECT COUNT(*) FROM user_starred_artists WHERE user_id = $1', [userId]),
    ]);
    const totalTracks = parseInt(tracksCountRes.rows[0].count, 10);
    const totalAlbums = parseInt(albumsCountRes.rows[0].count, 10);
    const totalArtists = parseInt(artistsCountRes.rows[0].count, 10);

    const [tracksRes, albumsRes, artistsRes] = await Promise.all([
      query(
        `SELECT t.id, t.file_name, t.duration, t.title, t.track_number,
                t.disc_number, t.genre, t.year, t.bitrate, t.sample_rate, t.format,
                (t.missing_since IS NULL) AS available,
                COALESCE(t.track_artist_credit, a.name) as artist, a.name as primary_artist, a.id as artist_id,
                al.title as album, al.id as album_id,
                al.cover_path as album_cover_path,
                COALESCE(t.cover_path, al.cover_path) as cover_path,
                true as is_favorite
         FROM user_starred_tracks st
         JOIN tracks t ON st.track_id = t.id
         LEFT JOIN artists a ON t.artist_id = a.id
         LEFT JOIN albums al ON t.album_id = al.id
         WHERE st.user_id = $1
         ORDER BY st.created_at DESC, t.id ASC
         LIMIT $2 OFFSET $3`,
        [userId, safeLimit, safeOffset]
      ),
      query(
        `SELECT ${ALBUM_PUBLIC_COLUMNS}, a.name as artist, al.artist_id,
                COALESCE(ts.track_count, 0)::int as track_count,
                COALESCE(ts.duration, 0)::real as duration,
                true as is_favorite
         FROM user_starred_albums sa
         JOIN albums al ON sa.album_id = al.id
         LEFT JOIN artists a ON al.artist_id = a.id
         LEFT JOIN (
           SELECT album_id, COUNT(*) as track_count, COALESCE(SUM(duration), 0) as duration
           FROM tracks
           WHERE missing_since IS NULL AND album_id IS NOT NULL
           GROUP BY album_id
         ) ts ON ts.album_id = al.id
         WHERE sa.user_id = $1
         ORDER BY sa.created_at DESC, al.id ASC
         LIMIT $2 OFFSET $3`,
        [userId, safeLimit, safeOffset]
      ),
      query(
        `SELECT a.*,
                COALESCE(ts.track_count, 0)::int as track_count,
                COALESCE(ac.album_count, 0)::int as album_count,
                true as is_favorite
         FROM user_starred_artists sa
         JOIN artists a ON sa.artist_id = a.id
         LEFT JOIN (
           SELECT artist_id, COUNT(DISTINCT track_id) as track_count
           FROM (
             SELECT t.artist_id, t.id AS track_id
             FROM tracks t
             WHERE t.artist_id IS NOT NULL AND t.missing_since IS NULL
             UNION ALL
             SELECT c.artist_id, c.track_id
             FROM track_credits c
             JOIN tracks t ON t.id = c.track_id
             WHERE c.role IN ('artist', 'albumartist') AND t.missing_since IS NULL
           ) tc
           GROUP BY artist_id
         ) ts ON ts.artist_id = a.id
         LEFT JOIN (
           SELECT al.artist_id, COUNT(*) as album_count
           FROM albums al
           WHERE al.artist_id IS NOT NULL
             AND EXISTS (SELECT 1 FROM tracks t WHERE t.album_id = al.id AND t.missing_since IS NULL)
           GROUP BY al.artist_id
         ) ac ON ac.artist_id = a.id
         WHERE sa.user_id = $1
         ORDER BY sa.created_at DESC, a.id ASC
         LIMIT $2 OFFSET $3`,
        [userId, safeLimit, safeOffset]
      ),
    ]);

    return {
      tracks: tracksRes.rows,
      albums: albumsRes.rows,
      artists: artistsRes.rows,
      total_tracks: totalTracks,
      total_albums: totalAlbums,
      total_artists: totalArtists,
      limit: safeLimit,
      offset: safeOffset,
    };
  });

  async function toggleFavorite(req, reply, { table, column, responseKey }) {
    const userId = req.user.id;
    const entityId = parseIntParam(req.params.id, { allowZero: false });
    if (entityId === null) {
      return reply.status(400).send({ error: `Invalid ${responseKey}` });
    }
    try {
      const starred = await transaction(async (client) => {
        await client.query(
          `SELECT pg_advisory_xact_lock(hashtextextended($1 || ':' || $2::text || ':' || $3::text, 0))`,
          [table, userId, entityId]
        );
        const del = await client.query(
          `DELETE FROM ${table} WHERE user_id = $1 AND ${column} = $2`,
          [userId, entityId]
        );
        if (del.rowCount > 0) return false;
        await client.query(
          `INSERT INTO ${table} (user_id, ${column}) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
          [userId, entityId]
        );
        return true;
      });
      return { starred, [responseKey]: entityId };
    } catch (err) {
      if (err?.code === '23503') {
        return reply.status(404).send({ error: 'Not found' });
      }
      throw err;
    }
  }

  fastify.post('/api/favorites/track/:id', { preHandler: requireAuth }, (req, reply) =>
    toggleFavorite(req, reply, { table: 'user_starred_tracks', column: 'track_id', responseKey: 'trackId' })
  );

  fastify.post('/api/favorites/album/:id', { preHandler: requireAuth }, (req, reply) =>
    toggleFavorite(req, reply, { table: 'user_starred_albums', column: 'album_id', responseKey: 'albumId' })
  );

  fastify.post('/api/favorites/artist/:id', { preHandler: requireAuth }, (req, reply) =>
    toggleFavorite(req, reply, { table: 'user_starred_artists', column: 'artist_id', responseKey: 'artistId' })
  );

  // ---- Genres ----
  fastify.get('/api/genres', { preHandler: requireAuth }, async () => {
    const { rows } = await query(
      `SELECT genre AS name, COUNT(*)::int AS track_count FROM tracks t
       CROSS JOIN LATERAL jsonb_array_elements_text(CASE
         WHEN jsonb_array_length(COALESCE(t.metadata->'genres','[]'::jsonb))>0 THEN t.metadata->'genres'
         WHEN NULLIF(TRIM(t.genre),'') IS NOT NULL THEN jsonb_build_array(t.genre) ELSE '[]'::jsonb END) g(genre)
       WHERE missing_since IS NULL GROUP BY genre ORDER BY track_count DESC, genre ASC LIMIT 50`
    );
    return rows;
  });

  // ---- Scrobble ----
  fastify.post('/api/scrobble/:id', { preHandler: requireAuth }, async (req, reply) => {
    const trackId = parseIntParam(req.params.id, { allowZero: false });
    if (trackId === null) {
      return reply.status(400).send({ error: 'Invalid track ID' });
    }
    const userId = req.user?.id || null;
    const eventId = req.body?.eventId ?? null;
    if (eventId !== null && (typeof eventId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(eventId))) {
      return reply.status(400).send({ error: 'Invalid playback event ID' });
    }

    try {
      await transaction(async (client) => {
        const { rows } = await client.query('SELECT id FROM tracks WHERE id = $1 FOR KEY SHARE', [trackId]);
        if (!rows.length) throw Object.assign(new Error('Track not found'), { statusCode: 404 });
        const inserted = await client.query(
          `INSERT INTO play_history (user_id, track_id, played_at, event_id) VALUES ($1, $2, NOW(), $3)
           ON CONFLICT (user_id, event_id) DO NOTHING RETURNING id`, [userId, trackId, eventId]);
        if (inserted.rowCount) await client.query(
          'UPDATE tracks SET play_count = play_count + 1, last_played_at = NOW() WHERE id = $1', [trackId]);
      });
      return { success: true };
    } catch (err) {
      if (err.statusCode === 404) {
        return reply.status(404).send({ error: 'Track not found' });
      }
      throw err;
    }
  });

  // ---- Lyrics settings & cache management ----
  fastify.get('/api/lyrics/settings', { preHandler: requireAuth }, async (req) => {
    const sources = await getUserLyricsSources(req.user?.id);
    return decorateLyricsSettings(sources);
  });

  fastify.put('/api/lyrics/settings', { preHandler: requireAuth }, async (req, reply) => {
    const rawSources = req.body?.sources;
    if (!Array.isArray(rawSources)) {
      return reply.status(400).send({ error: 'sources must be an array' });
    }
    const saved = await saveUserLyricsSources(req.user.id, rawSources);
    return decorateLyricsSettings(saved);
  });

  const inFlightLyrics = new Map();

  fastify.delete('/api/lyrics/cache', { preHandler: requireAuth }, async (req, reply) => {
    if (!req.user?.is_admin) {
      return reply.status(403).send({ error: 'Admin access required' });
    }
    const result = await query('DELETE FROM track_lyrics');
    return { cleared: result.rowCount || 0 };
  });

  function clampOffsetMs(raw) {
    if (typeof raw !== 'number' && (typeof raw !== 'string' || !raw.trim())) return null;
    const num = Math.round(Number(raw));
    if (!Number.isFinite(num)) return null;
    return Math.max(-5000, Math.min(5000, num));
  }

  function formatLyricsPayload(result, { offsetMs = 0, manualOverride = false } = {}) {
    const out = {
      synced: Boolean(result.synced),
      type: result.type || (result.synced ? 'line' : 'plain'),
      lyrics: result.lyrics,
      source: result.source || 'lrclib',
      offsetMs: Number.isFinite(Number(offsetMs)) ? Math.round(Number(offsetMs)) : 0,
      manualOverride: Boolean(manualOverride),
    };
    const enhanced = result.enhancedLyrics ?? result.enhanced_lyrics;
    if (enhanced) out.enhancedLyrics = enhanced;
    const attr = result.attribution || result.provider_meta?.attribution;
    if (attr) out.attribution = attr;
    const rich = Array.isArray(result.richLines) && result.richLines.length > 0
      ? result.richLines
      : (Array.isArray(result.provider_meta?.richLines) && result.provider_meta.richLines.length > 0
        ? result.provider_meta.richLines
        : null);
    if (rich) out.richLines = rich;
    return out;
  }

  async function loadTrackMetaForLyrics(trackId) {
    const { rows } = await query(
      `SELECT t.file_path, t.title, t.file_name, t.duration,
              COALESCE(t.track_artist_credit, a.name) as artist, al.title as album,
              md5(jsonb_build_array(t.file_path,t.title,t.file_name,t.duration,
                COALESCE(t.track_artist_credit,a.name),al.title,t.content_hash)::text) AS lyrics_key
       FROM tracks t
       LEFT JOIN artists a ON t.artist_id = a.id
       LEFT JOIN albums al ON t.album_id = al.id
       WHERE t.id = $1`,
      [trackId]
    );
    return rows[0] || null;
  }

  function buildLyricsStorageFields(result) {
    const enhancedValue =
      typeof result.enhancedLyrics === 'string'
        ? result.enhancedLyrics
        : result.source === 'lrc.red'
          ? ''
          : null;
    const meta = {};
    if (result.attribution) meta.attribution = result.attribution;
    if (Array.isArray(result.richLines) && result.richLines.length > 0) meta.richLines = result.richLines;
    const providerMeta = Object.keys(meta).length > 0 ? JSON.stringify(meta) : null;
    return { enhancedValue, providerMeta };
  }

  async function saveUserLyricsOverride(userId, trackId, result, { offsetMs = 0 } = {}) {
    const { enhancedValue, providerMeta } = buildLyricsStorageFields(result);
    const safeOffset = Number.isFinite(Number(offsetMs)) ? Math.round(Number(offsetMs)) : 0;
    const res = await query(
      `INSERT INTO user_track_lyrics
         (user_id, track_id, synced, type, lyrics, enhanced_lyrics, source, provider_meta, offset_ms, manual_override, fetched_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, TRUE, NOW(), NOW())
       ON CONFLICT (user_id, track_id) DO UPDATE SET
         synced = EXCLUDED.synced,
         type = EXCLUDED.type,
         lyrics = EXCLUDED.lyrics,
         enhanced_lyrics = EXCLUDED.enhanced_lyrics,
         source = EXCLUDED.source,
         provider_meta = EXCLUDED.provider_meta,
         offset_ms = EXCLUDED.offset_ms,
         manual_override = TRUE,
         fetched_at = NOW(),
         updated_at = NOW()
       RETURNING offset_ms`,
      [
        userId,
        trackId,
        !!result.synced,
        result.type || (result.synced ? 'line' : 'plain'),
        result.lyrics,
        enhancedValue,
        result.source || 'imported',
        providerMeta,
        safeOffset,
      ]
    );
    return Number(res.rows[0]?.offset_ms || 0) || 0;
  }

  // ---- Lyrics candidate search, manual match selection, import, offset, reset ----
  fastify.get('/api/lyrics/candidates', { preHandler: requireAuth }, async (req, reply) => {
    const invalidParam = hasInvalidQueryParam(req.query, ['id', 'title', 'artist', 'duration']);
    if (invalidParam) {
      return reply.status(400).send({ error: `Invalid ${invalidParam} parameter` });
    }
    const { id, title, artist, duration } = req.query || {};
    let trackId = null;
    if (id !== undefined && id !== '') {
      trackId = parseIntParam(id, { allowZero: false });
      if (trackId === null) {
        return reply.status(400).send({ error: 'Invalid track ID' });
      }
    }

    const userSources = await getUserLyricsSources(req.user?.id);
    const enabledSources = userSources.filter((s) => s.enabled).map((s) => s.id);

    let trackMeta = {
      title: typeof title === 'string' ? title.slice(0, 200) : '',
      artist: typeof artist === 'string' ? artist.slice(0, 200) : '',
      album: '',
      duration: duration ? parseFloat(duration) : 0,
    };

    if (trackId) {
      const row = await loadTrackMetaForLyrics(trackId);
      if (!row) return reply.status(404).send({ error: 'Track not found' });
      trackMeta = {
        title: (typeof title === 'string' && title.trim()) ? title.trim().slice(0, 200) : (row.title || row.file_name || ''),
        artist: (typeof artist === 'string' && artist.trim()) ? artist.trim().slice(0, 200) : (row.artist || ''),
        album: row.album || '',
        duration: row.duration || 0,
      };
    }

    if (!trackMeta.title) {
      return reply.status(400).send({ error: 'Track title is required' });
    }

    const candidates = await searchAllCandidates({ enabledSources, trackMeta });
    return { candidates };
  });

  fastify.post('/api/lyrics/select', { preHandler: requireAuth }, async (req, reply) => {
    const trackId = parseIntParam(req.body?.trackId, { allowZero: false });
    const providerId = typeof req.body?.providerId === 'string' ? req.body.providerId.trim() : '';
    const candidateId = typeof req.body?.candidateId === 'string' ? req.body.candidateId.trim() : '';

    if (trackId === null || !providerId || !candidateId || candidateId.length > 256) {
      return reply.status(400).send({ error: 'trackId, providerId, and candidateId are required' });
    }

    const row = await loadTrackMetaForLyrics(trackId);
    if (!row) return reply.status(404).send({ error: 'Track not found' });

    const trackMeta = {
      title: row.title || row.file_name || '',
      artist: row.artist || '',
      album: row.album || '',
      duration: row.duration || 0,
    };

    const result = await fetchCandidateFromProvider(providerId, candidateId, trackMeta);
    if (!result) {
      return reply.status(404).send({ error: 'Could not load lyrics for selected match' });
    }

    const savedOffset = await saveUserLyricsOverride(req.user.id, trackId, result, { offsetMs: 0 });
    return formatLyricsPayload(result, { offsetMs: savedOffset, manualOverride: true });
  });

  fastify.post('/api/lyrics/import', { preHandler: requireAuth }, async (req, reply) => {
    const trackId = parseIntParam(req.body?.trackId, { allowZero: false });
    const content = typeof req.body?.content === 'string' ? req.body.content : '';
    const hasOffset = req.body?.offsetMs !== undefined && req.body?.offsetMs !== null;
    const offsetMs = hasOffset ? clampOffsetMs(req.body.offsetMs) : 0;

    if (trackId === null) {
      return reply.status(400).send({ error: 'Valid trackId is required' });
    }
    if (!content.trim() || Buffer.byteLength(content, 'utf8') > 512 * 1024) {
      return reply.status(400).send({ error: 'Lyrics content is required (max 512 KB)' });
    }
    if (hasOffset && offsetMs === null) {
      return reply.status(400).send({ error: 'offsetMs must be a number between -5000 and 5000' });
    }

    const row = await loadTrackMetaForLyrics(trackId);
    if (!row) return reply.status(404).send({ error: 'Track not found' });

    const durationMs = row.duration ? Math.round(row.duration * 1000) : 0;
    const parsed = parseImportedLyrics(content, { source: 'imported', durationMs });
    if (!parsed) {
      return reply.status(400).send({ error: 'Could not parse lyrics content' });
    }

    const savedOffset = await saveUserLyricsOverride(req.user.id, trackId, parsed, {
      offsetMs: offsetMs ?? 0,
    });
    return formatLyricsPayload(parsed, { offsetMs: savedOffset, manualOverride: true });
  });

  fastify.put('/api/lyrics/offset', { preHandler: requireAuth }, async (req, reply) => {
    const trackId = parseIntParam(req.body?.trackId, { allowZero: false });
    const offsetMs = clampOffsetMs(req.body?.offsetMs);
    if (trackId === null || offsetMs === null) {
      return reply.status(400).send({ error: 'Valid trackId and offsetMs (-5000..5000) are required' });
    }
    const trackCheck = await query('SELECT id FROM tracks WHERE id = $1', [trackId]);
    if (trackCheck.rowCount === 0) {
      return reply.status(404).send({ error: 'Track not found' });
    }
    // Store per-user timing offset without mutating shared track_lyrics or fetched_at (preserves Spicy Lyrics 30-day TTL).
    const res = await query(
      `INSERT INTO user_track_lyrics (user_id, track_id, offset_ms, manual_override, updated_at)
       VALUES ($1, $2, $3, FALSE, NOW())
       ON CONFLICT (user_id, track_id) DO UPDATE SET
         offset_ms = EXCLUDED.offset_ms,
         updated_at = NOW()
       RETURNING offset_ms`,
      [req.user.id, trackId, offsetMs]
    );
    return { offsetMs: res.rows[0].offset_ms };
  });

  fastify.delete('/api/lyrics/override/:trackId', { preHandler: requireAuth }, async (req, reply) => {
    const trackId = parseIntParam(req.params?.trackId, { allowZero: false });
    if (trackId === null) {
      return reply.status(400).send({ error: 'Valid trackId is required' });
    }
    await query('DELETE FROM user_track_lyrics WHERE user_id = $1 AND track_id = $2', [req.user.id, trackId]);
    return { reset: true };
  });

  // ---- Lyrics (Per-user Override -> Cache -> User-prioritized pipeline -> Plain fallback) ----
  fastify.get('/api/lyrics', { preHandler: requireAuth }, async (req, reply) => {
    const invalidParam = hasInvalidQueryParam(req.query, ['id', 'title', 'artist', 'duration']);
    if (invalidParam) {
      return reply.status(400).send({ error: `Invalid ${invalidParam} parameter` });
    }
    const { id, title, artist, duration } = req.query || {};
    let trackId = null;
    if (id !== undefined && id !== '') {
      trackId = parseIntParam(id, { allowZero: false });
      if (trackId === null) {
        return reply.status(400).send({ error: 'Invalid track ID' });
      }
    }

    const userSources = await getUserLyricsSources(req.user?.id);
    const canWriteSharedCache = Boolean(trackId && isDefaultLyricsSources(userSources));
    const enabledSources = userSources.filter((s) => s.enabled).map((s) => s.id);
    const enabledSet = new Set(enabledSources);

    let trackPath = null;
    let trackTitle = typeof title === 'string' ? title.slice(0, 200) : null;
    let trackArtist = typeof artist === 'string' ? artist.slice(0, 200) : null;
    let trackDuration = duration ? parseFloat(duration) : null;
    let trackAlbum = null;
    let baseLyricsKey = null;
    let trackLyricsKey = null;
    let userOffsetMs = 0;

    // 1. If trackId provided, validate track and check per-user manual override + shared auto-cache
    let cachedPlain = null;
    if (trackId) {
      const trackRow = await loadTrackMetaForLyrics(trackId);
      if (!trackRow) {
        return reply.status(404).send({ error: 'Track not found' });
      }

      const userOverrideRes = await query(
        `SELECT synced, type, lyrics, enhanced_lyrics, source, provider_meta, offset_ms, manual_override, fetched_at, updated_at
         FROM user_track_lyrics WHERE user_id = $1 AND track_id = $2`,
        [req.user.id, trackId]
      );
      const userRow = userOverrideRes.rows[0] || null;
      if (userRow) {
        userOffsetMs = Number(userRow.offset_ms || 0) || 0;
      }

      if (userRow?.manual_override && userRow.lyrics) {
        const fetchedTs = userRow.fetched_at || userRow.updated_at;
        if (userRow.source === 'spicy_lyrics' && isSpicyLyricsCacheExpired(fetchedTs)) {
          await query(
            `UPDATE user_track_lyrics
             SET synced = NULL, type = NULL, lyrics = NULL, enhanced_lyrics = NULL,
                 source = NULL, provider_meta = NULL, manual_override = FALSE, fetched_at = NULL
             WHERE user_id = $1 AND track_id = $2 AND source = 'spicy_lyrics'`,
            [req.user.id, trackId]
          ).catch(() => {});
        } else {
          return formatLyricsPayload(userRow, {
            offsetMs: userOffsetMs,
            manualOverride: true,
          });
        }
      }

      if (enabledSources.length === 0) {
        return reply.status(404).send({ error: 'Lyrics not found' });
      }

      // Strictly use DB metadata when id is provided
      trackPath = trackRow.file_path;
      trackTitle = trackRow.title || trackRow.file_name;
      trackArtist = trackRow.artist || null;
      trackDuration = trackRow.duration || null;
      trackAlbum = trackRow.album || null;
      baseLyricsKey = trackRow.lyrics_key;
      trackLyricsKey = effectiveLyricsCacheKey(trackRow.lyrics_key, userSources);

      const cacheRes = await query(
        `SELECT synced, type, lyrics, enhanced_lyrics, source, provider_meta, offset_ms, manual_override, metadata_key, updated_at
         FROM track_lyrics WHERE track_id = $1`,
        [trackId]
      );
      let existingRow = cacheRes.rows[0] || null;
      if (!userRow && existingRow?.offset_ms) {
        userOffsetMs = Number(existingRow.offset_ms || 0) || 0;
      }

      let cachedRow = existingRow && existingRow.metadata_key === trackLyricsKey ? existingRow : null;
      if (cachedRow?.source === 'spicy_lyrics' && isSpicyLyricsCacheExpired(cachedRow.updated_at)) {
        await query(
          "DELETE FROM track_lyrics WHERE track_id = $1 AND source = 'spicy_lyrics'",
          [trackId]
        ).catch(() => {});
        cachedRow = null;
      }
      if (cachedRow?.synced && enabledSet.has(cachedRow.source)) {
        let { synced, type, lyrics, enhanced_lyrics: enhancedLyrics, source, provider_meta: providerMeta } = cachedRow;
        // One-time backfill for pre-migration lrc.red rows that had word timestamps stripped.
        if (source === 'lrc.red' && enhancedLyrics === null && trackTitle) {
          const refreshed = await fetchLrcRedLyrics({
            title: trackTitle, artist: trackArtist, album: trackAlbum, duration: trackDuration,
          });
          if (refreshed) {
            if (canWriteSharedCache) {
              await saveLyricsToDb(trackId, refreshed, trackLyricsKey, baseLyricsKey);
            }
            return formatLyricsPayload(refreshed, { offsetMs: userOffsetMs, manualOverride: false });
          }
        }
        return formatLyricsPayload(
          { synced, type, lyrics, enhancedLyrics, source, provider_meta: providerMeta },
          { offsetMs: userOffsetMs, manualOverride: false }
        );
      }
      if (cachedRow?.lyrics?.trim() && enabledSet.has(cachedRow.source)) {
        cachedPlain = cachedRow;
      }
    } else if (enabledSources.length === 0) {
      return reply.status(404).send({ error: 'Lyrics not found' });
    }

    // Avoid re-querying external providers when cached plain lyrics were already fetched recently.
    const EXTERNAL_PLAIN_SOURCES = new Set(['lrclib', 'lrc.red', 'spicy_lyrics', 'amll', 'unison', 'netease', 'kugou', 'qqmusic']);
    const recentExternalPlain = Boolean(
      cachedPlain
      && EXTERNAL_PLAIN_SOURCES.has(cachedPlain.source)
      && cachedPlain.updated_at
      && (Date.now() - new Date(cachedPlain.updated_at).getTime() < 7 * 24 * 60 * 60 * 1000)
    );

    const trackMeta = {
      title: trackTitle,
      artist: trackArtist,
      album: trackAlbum,
      duration: trackDuration,
    };

    const resolveKey = trackId && trackLyricsKey ? `${trackId}:${trackLyricsKey}` : null;
    const runPipeline = () => resolveLyricsFromPipeline({
      enabledSources,
      trackPath,
      trackMeta,
      recentExternalPlain,
    });
    let resolved;
    if (resolveKey && inFlightLyrics.has(resolveKey)) {
      resolved = await inFlightLyrics.get(resolveKey);
    } else if (resolveKey && inFlightLyrics.size < 200) {
      const pending = runPipeline();
      inFlightLyrics.set(resolveKey, pending);
      try {
        resolved = await pending;
      } finally {
        if (inFlightLyrics.get(resolveKey) === pending) {
          inFlightLyrics.delete(resolveKey);
        }
      }
    } else {
      resolved = await runPipeline();
    }

    if (resolved?.synced) {
      if (canWriteSharedCache) {
        await saveLyricsToDb(trackId, resolved, trackLyricsKey, baseLyricsKey);
      }
      return formatLyricsPayload(resolved, { offsetMs: userOffsetMs, manualOverride: false });
    }

    // Fall back to the highest-priority plain lyrics (or cached plain).
    const bestPlain = resolved || cachedPlain;
    if (bestPlain) {
      if (canWriteSharedCache && bestPlain !== cachedPlain) {
        await saveLyricsToDb(trackId, bestPlain, trackLyricsKey, baseLyricsKey);
      }
      return formatLyricsPayload(bestPlain, { offsetMs: userOffsetMs, manualOverride: false });
    }

    return reply.status(404).send({ error: 'Lyrics not found' });
  });

  async function saveLyricsToDb(trackId, result, metadataKey, expectedBaseLyricsKey = null) {
    try {
      const { enhancedValue, providerMeta } = buildLyricsStorageFields(result);
      await query(
        `INSERT INTO track_lyrics (track_id, synced, type, lyrics, enhanced_lyrics, source, provider_meta, metadata_key, offset_ms, manual_override, updated_at)
         SELECT t.id, $2, $3, $4, $5, $6, $7::jsonb, $8, 0, FALSE, NOW()
         FROM tracks t
         LEFT JOIN artists a ON t.artist_id = a.id
         LEFT JOIN albums al ON t.album_id = al.id
         WHERE t.id = $1
           AND ($9::text IS NULL OR md5(jsonb_build_array(t.file_path,t.title,t.file_name,t.duration,
             COALESCE(t.track_artist_credit,a.name),al.title,t.content_hash)::text) = $9)
         ON CONFLICT (track_id) DO UPDATE SET
           synced = EXCLUDED.synced,
           type = EXCLUDED.type,
           lyrics = EXCLUDED.lyrics,
           enhanced_lyrics = EXCLUDED.enhanced_lyrics,
           source = EXCLUDED.source,
           provider_meta = EXCLUDED.provider_meta,
           metadata_key = EXCLUDED.metadata_key,
           manual_override = FALSE,
           updated_at = NOW()`,
        [
          trackId,
          !!result.synced,
          result.type || 'plain',
          result.lyrics,
          enhancedValue,
          result.source || 'lrclib',
          providerMeta,
          metadataKey,
          expectedBaseLyricsKey,
        ]
      );
    } catch {}
  }
}

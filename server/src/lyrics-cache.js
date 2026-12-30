import { query } from './db.js';

export const LYRICS_METADATA_KEY_SQL =
  'md5(jsonb_build_array(t.file_path,t.title,t.file_name,t.duration,COALESCE(t.track_artist_credit,a.name),al.title,t.content_hash)::text)';

export async function loadTrackMetaForLyrics(trackId) {
  const { rows } = await query(
    `SELECT t.file_path, t.title, t.file_name, t.duration,
            COALESCE(t.track_artist_credit, a.name) AS artist, al.title AS album,
            ${LYRICS_METADATA_KEY_SQL} AS lyrics_key
     FROM tracks t
     LEFT JOIN artists a ON t.artist_id = a.id
     LEFT JOIN albums al ON t.album_id = al.id
     WHERE t.id = $1`,
    [trackId]
  );
  return rows[0] || null;
}

import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { query } from './db.js';
import { resolveCoverFile } from './cover.js';
import { getArtistImage } from './spotify.js';
import { isWithinRoot } from './paths.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ARTIST_IMAGE_EXTS = ['.jpg', '.jpeg', '.png', '.webp'];
const LOCAL_ARTIST_FILENAMES = ['artist.jpg', 'artist.jpeg', 'artist.png', 'artist.webp', 'Artist.jpg', 'Artist.png'];

function getCoversDir() {
  return path.resolve(process.env.COVERS_DIR || path.join(__dirname, '../covers'));
}

async function resolveCachedArtistPortrait(artistId) {
  const coversDir = getCoversDir();
  for (const ext of ARTIST_IMAGE_EXTS) {
    const file = await resolveCoverFile(path.join(coversDir, `artist_${artistId}${ext}`));
    if (file) return file;
  }
  return null;
}

async function resolveLocalArtistFolderPortrait(artistId, artistName) {
  const musicDir = process.env.MUSIC_DIR ? path.resolve(process.env.MUSIC_DIR) : null;
  if (!musicDir || !artistName) return null;

  const { rows } = await query(
    `SELECT DISTINCT folder_path
     FROM albums
     WHERE artist_id = $1 AND folder_path IS NOT NULL
     LIMIT 10`,
    [artistId]
  );

  const lowerName = artistName.toLowerCase().trim();
  const checkedDirs = new Set();
  for (const row of rows) {
    const parentDir = path.dirname(row.folder_path);
    if (!parentDir || checkedDirs.has(parentDir)) continue;
    checkedDirs.add(parentDir);
    if (path.resolve(parentDir) === musicDir || !isWithinRoot(musicDir, parentDir)) continue;
    if (path.basename(parentDir).toLowerCase().trim() !== lowerName) continue;

    for (const filename of LOCAL_ARTIST_FILENAMES) {
      const candidate = await resolveCoverFile(path.join(parentDir, filename), { allowMusic: true });
      if (candidate) return candidate;
    }
  }
  return null;
}

async function resolveCoverPathToFile(coverPath) {
  if (!coverPath) return null;
  const clean = String(coverPath).split('?')[0];
  if (path.isAbsolute(clean) && !clean.startsWith('/api/')) {
    return resolveCoverFile(clean, { allowMusic: true });
  }
  return resolveCoverFile(path.join(getCoversDir(), path.basename(clean)));
}

/**
 * Resolves the avatar image file for an artist in strict priority order:
 * 1. Cached portrait on disk (`artist_<id>.(jpg|jpeg|png|webp)`)
 * 2. Local `artist.*` file inside a matching artist directory under `MUSIC_DIR`
 * 3. External portrait fetched & cached via Spotify/Deezer (strict exact-name match)
 * 4. Artist's own primary album cover (latest by year, deterministic — never featured albums)
 * 5. Artist's own primary track cover (unique track art or own album art)
 *
 * Feature-only artists without a real portrait return `null` so clients render
 * their default artist placeholder instead of another artist's album artwork.
 */
export async function resolveArtistCover(artistId, { allowExternal = true, allowAlbumFallback = true } = {}) {
  const id = Number(artistId);
  if (!Number.isSafeInteger(id) || id <= 0 || id > 2147483647) return null;

  const cached = await resolveCachedArtistPortrait(id);
  if (cached) return cached;

  const { rows: artistRows } = await query('SELECT id, name FROM artists WHERE id = $1', [id]);
  const artist = artistRows[0];
  if (!artist) return null;

  const localPortrait = await resolveLocalArtistFolderPortrait(id, artist.name);
  if (localPortrait) return localPortrait;

  if (allowExternal && process.env.ARTIST_IMAGE_LOOKUP !== 'false') {
    const fetched = await getArtistImage(artist.name, id);
    if (fetched) {
      const resolved = await resolveCachedArtistPortrait(id);
      if (resolved) return resolved;
    }
  }

  if (!allowAlbumFallback) return null;

  const { rows: ownAlbums } = await query(
    `SELECT al.cover_path
     FROM albums al
     WHERE al.artist_id = $1
       AND al.cover_path IS NOT NULL
       AND EXISTS (SELECT 1 FROM tracks t WHERE t.album_id = al.id AND t.missing_since IS NULL)
     ORDER BY al.year DESC NULLS LAST, al.id DESC
     LIMIT 1`,
    [id]
  );
  if (ownAlbums[0]?.cover_path) {
    const file = await resolveCoverPathToFile(ownAlbums[0].cover_path);
    if (file) return file;
  }

  const { rows: ownTracks } = await query(
    `SELECT CASE
              WHEN t.cover_path IS NOT NULL THEN t.cover_path
              WHEN al.artist_id = $1 THEN al.cover_path
              ELSE NULL
            END AS cover_path
     FROM tracks t
     LEFT JOIN albums al ON al.id = t.album_id
     WHERE t.artist_id = $1
       AND t.missing_since IS NULL
       AND (t.cover_path IS NOT NULL OR (al.artist_id = $1 AND al.cover_path IS NOT NULL))
     ORDER BY t.year DESC NULLS LAST, t.id DESC
     LIMIT 1`,
    [id]
  );
  if (ownTracks[0]?.cover_path) {
    const file = await resolveCoverPathToFile(ownTracks[0].cover_path);
    if (file) return file;
  }

  return null;
}

export async function resolveArtistCoverPathString(artistId, options) {
  return resolveArtistCover(artistId, options);
}

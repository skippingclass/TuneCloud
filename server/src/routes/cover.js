import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { bearerToken, sessionUser } from '../auth.js';
import { parseIntParam } from '../paths.js';
import { parseRange } from '../streaming.js';
import { resolveCoverFile, sendCoverFile } from '../cover.js';
import { resolveArtistCover } from '../artist-cover.js';
import { getAlbumMotionMeta, resolveAlbumMotionFile } from '../motion-cover.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
function getCoversDir() {
  return path.resolve(process.env.COVERS_DIR || path.join(__dirname, '../../covers'));
}

const ALLOWED_COVER_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif', '.bmp']);

async function isAuthenticatedCaller(req) {
  const token = bearerToken(req);
  if (!token) return false;
  try {
    return Boolean(await sessionUser(token, 'access'));
  } catch {
    return false;
  }
}

async function serveCover(req, reply, filename, { allowMusic = true } = {}) {
  const clean = String(filename || '').split('?')[0];
  if (!ALLOWED_COVER_EXTS.has(path.extname(clean).toLowerCase())) {
    return reply.status(404).send({ error: 'Not found' });
  }
  const target = allowMusic && path.isAbsolute(clean) && !clean.startsWith('/api/')
    ? clean
    : path.join(getCoversDir(), path.basename(clean));
  const filepath = await resolveCoverFile(target, { allowMusic });
  if (!filepath) return reply.status(404).send({ error: 'Not found' });
  return sendCoverFile(req, reply, filepath, req.query.size);
}

async function sendMotionMp4(req, reply, filepath) {
  let stat;
  try {
    stat = await fsp.stat(filepath);
  } catch {
    return reply.status(404).send({ error: 'No animated cover' });
  }
  const fileSize = stat.size;
  const parsedRange = parseRange(req.headers.range, fileSize);

  reply
    .header('Accept-Ranges', 'bytes')
    .header('Cache-Control', 'public, max-age=604800')
    .header('Cross-Origin-Resource-Policy', 'cross-origin')
    .type('video/mp4');

  if (parsedRange?.invalid) {
    return reply.code(416).header('Content-Range', `bytes */${fileSize}`).send();
  }

  if (parsedRange) {
    const { start, end } = parsedRange;
    const chunkSize = end - start + 1;
    return reply
      .code(206)
      .header('Content-Range', `bytes ${start}-${end}/${fileSize}`)
      .header('Content-Length', chunkSize)
      .send(fs.createReadStream(filepath, { start, end }));
  }

  return reply.header('Content-Length', fileSize).send(fs.createReadStream(filepath));
}

const PUBLIC_COVER_RATE_LIMIT = { rateLimit: { max: 600, timeWindow: '1 minute' } };
const LOOKUP_COVER_RATE_LIMIT = { rateLimit: { max: 120, timeWindow: '1 minute' } };

export default async function coverRoutes(fastify) {
  fastify.get('/api/cover/artist/:id', { config: LOOKUP_COVER_RATE_LIMIT }, async (req, reply) => {
    const artistId = parseIntParam(req.params.id, { allowZero: false });
    if (artistId === null) return reply.code(400).send({ error: 'Invalid ID' });
    const authed = await isAuthenticatedCaller(req);
    // Keep cached/local artist covers public, but require auth to trigger outbound Spotify/Deezer lookups.
    const allowExternal = authed && req.query.external !== 'false';
    const allowAlbumFallback = req.query.fallback !== 'none';
    const filepath = await resolveArtistCover(artistId, { allowExternal, allowAlbumFallback });
    if (!filepath) return reply.code(404).send({ error: 'No cover' });
    return sendCoverFile(req, reply, filepath, req.query.size);
  });

  fastify.get('/api/cover/album/:id/motion', { config: LOOKUP_COVER_RATE_LIMIT }, async (req, reply) => {
    const albumId = parseIntParam(req.params.id, { allowZero: false });
    if (albumId === null) return reply.code(400).send({ error: 'Invalid ID' });
    const authed = await isAuthenticatedCaller(req);
    const meta = await getAlbumMotionMeta(albumId, { allowExternal: authed });
    reply.header('Cache-Control', meta.available ? 'public, max-age=3600' : 'public, max-age=600');
    return reply.send(meta);
  });

  fastify.get('/api/cover/album/:id/motion.mp4', { config: PUBLIC_COVER_RATE_LIMIT }, async (req, reply) => {
    const albumId = parseIntParam(req.params.id, { allowZero: false });
    if (albumId === null) return reply.code(400).send({ error: 'Invalid ID' });
    const variant = req.query.variant === 'tall' ? 'tall' : 'square';
    const authed = await isAuthenticatedCaller(req);
    const filepath = await resolveAlbumMotionFile(albumId, { variant, allowExternal: authed });
    if (!filepath) {
      return reply.status(404).send({ error: 'No animated cover' });
    }
    return sendMotionMp4(req, reply, filepath);
  });

  fastify.get('/api/cover/album/:id', { config: PUBLIC_COVER_RATE_LIMIT }, async (req, reply) => {
    const albumId = parseIntParam(req.params.id, { allowZero: false });
    if (albumId === null) return reply.code(400).send({ error: 'Invalid ID' });
    const { default: db } = await import('../db.js');
    const { rows } = await db.query('SELECT cover_path FROM albums WHERE id = $1', [albumId]);
    if (!rows[0]?.cover_path) {
      return reply.status(404).send({ error: 'No cover' });
    }
    return serveCover(req, reply, rows[0].cover_path);
  });

  fastify.get('/api/cover/track/:id', { config: PUBLIC_COVER_RATE_LIMIT }, async (req, reply) => {
    const trackId = parseIntParam(req.params.id, { allowZero: false });
    if (trackId === null) return reply.code(400).send({ error: 'Invalid ID' });
    const { default: db } = await import('../db.js');
    const { rows } = await db.query(
      'SELECT COALESCE(t.cover_path, al.cover_path) as cover_path FROM tracks t LEFT JOIN albums al ON t.album_id = al.id WHERE t.id = $1',
      [trackId]
    );
    if (!rows[0]?.cover_path) {
      return reply.status(404).send({ error: 'No cover' });
    }
    return serveCover(req, reply, rows[0].cover_path);
  });

  fastify.get('/api/cover/:filename', { config: PUBLIC_COVER_RATE_LIMIT }, async (req, reply) => {
    const raw = String(req.params.filename || '').split('?')[0];
    if (!raw || raw === '.' || raw === '..' || raw.includes('/') || raw.includes('\\') || path.basename(raw) !== raw) {
      return reply.status(404).send({ error: 'Not found' });
    }
    return serveCover(req, reply, raw, { allowMusic: false });
  });
}

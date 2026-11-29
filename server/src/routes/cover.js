import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { resolveCoverFile, sendCoverFile } from '../cover.js';
import { resolveArtistCover } from '../artist-cover.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
function getCoversDir() {
  return path.resolve(process.env.COVERS_DIR || path.join(__dirname, '../../covers'));
}

const ALLOWED_COVER_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif', '.bmp']);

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

export default async function coverRoutes(fastify) {
  fastify.get('/api/cover/artist/:id', async (req, reply) => {
    const allowExternal = req.query.external !== 'false';
    const allowAlbumFallback = req.query.fallback !== 'none';
    const filepath = await resolveArtistCover(req.params.id, { allowExternal, allowAlbumFallback });
    if (!filepath) return reply.code(404).send({ error: 'No cover' });
    return sendCoverFile(req, reply, filepath, req.query.size);
  });
  fastify.get('/api/cover/album/:id', async (req, reply) => {
    const { default: db } = await import('../db.js');
    const { rows } = await db.query('SELECT cover_path FROM albums WHERE id = $1', [req.params.id]);
    if (!rows[0]?.cover_path) {
      return reply.status(404).send({ error: 'No cover' });
    }
    return serveCover(req, reply, rows[0].cover_path);
  });

  fastify.get('/api/cover/track/:id', async (req, reply) => {
    const { default: db } = await import('../db.js');
    const { rows } = await db.query(
      'SELECT COALESCE(t.cover_path, al.cover_path) as cover_path FROM tracks t LEFT JOIN albums al ON t.album_id = al.id WHERE t.id = $1',
      [req.params.id]
    );
    if (!rows[0]?.cover_path) {
      return reply.status(404).send({ error: 'No cover' });
    }
    return serveCover(req, reply, rows[0].cover_path);
  });

  fastify.get('/api/cover/:filename', async (req, reply) => {
    const raw = String(req.params.filename || '').split('?')[0];
    if (!raw || raw === '.' || raw === '..' || raw.includes('/') || raw.includes('\\') || path.basename(raw) !== raw) {
      return reply.status(404).send({ error: 'Not found' });
    }
    return serveCover(req, reply, raw, { allowMusic: false });
  });
}

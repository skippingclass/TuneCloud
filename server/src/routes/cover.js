import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { resolveCoverFile, sendCoverFile } from '../cover.js';
import { resolveArtistCover } from '../artist-cover.js';
import { getAlbumMotionMeta, resolveAlbumMotionFile } from '../motion-cover.js';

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

async function sendMotionMp4(req, reply, filepath) {
  let stat;
  try {
    stat = await fsp.stat(filepath);
  } catch {
    return reply.status(404).send({ error: 'No animated cover' });
  }
  const fileSize = stat.size;
  const range = req.headers.range;

  reply
    .header('Accept-Ranges', 'bytes')
    .header('Cache-Control', 'public, max-age=604800')
    .header('Cross-Origin-Resource-Policy', 'cross-origin')
    .type('video/mp4');

  if (range && typeof range === 'string') {
    const match = /^bytes=(\d*)-(\d*)$/i.exec(range.trim());
    if (!match) {
      return reply.code(416).header('Content-Range', `bytes */${fileSize}`).send();
    }
    let start;
    let end;
    if (match[1] === '' && match[2] !== '') {
      const suffix = Number(match[2]);
      if (!Number.isSafeInteger(suffix) || suffix <= 0) {
        return reply.code(416).header('Content-Range', `bytes */${fileSize}`).send();
      }
      start = Math.max(0, fileSize - suffix);
      end = fileSize - 1;
    } else {
      start = Number(match[1]);
      end = match[2] !== '' ? Number(match[2]) : fileSize - 1;
    }
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= fileSize || end < start) {
      return reply.code(416).header('Content-Range', `bytes */${fileSize}`).send();
    }
    end = Math.min(end, fileSize - 1);
    const chunkSize = end - start + 1;
    return reply
      .code(206)
      .header('Content-Range', `bytes ${start}-${end}/${fileSize}`)
      .header('Content-Length', chunkSize)
      .send(fs.createReadStream(filepath, { start, end }));
  }

  return reply.header('Content-Length', fileSize).send(fs.createReadStream(filepath));
}

export default async function coverRoutes(fastify) {
  fastify.get('/api/cover/artist/:id', async (req, reply) => {
    const allowExternal = req.query.external !== 'false';
    const allowAlbumFallback = req.query.fallback !== 'none';
    const filepath = await resolveArtistCover(req.params.id, { allowExternal, allowAlbumFallback });
    if (!filepath) return reply.code(404).send({ error: 'No cover' });
    return sendCoverFile(req, reply, filepath, req.query.size);
  });

  fastify.get('/api/cover/album/:id/motion', async (req, reply) => {
    const meta = await getAlbumMotionMeta(req.params.id);
    reply.header('Cache-Control', meta.available ? 'public, max-age=3600' : 'public, max-age=600');
    return reply.send(meta);
  });

  fastify.get('/api/cover/album/:id/motion.mp4', async (req, reply) => {
    const variant = req.query.variant === 'tall' ? 'tall' : 'square';
    const filepath = await resolveAlbumMotionFile(req.params.id, { variant });
    if (!filepath) {
      return reply.status(404).send({ error: 'No animated cover' });
    }
    return sendMotionMp4(req, reply, filepath);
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

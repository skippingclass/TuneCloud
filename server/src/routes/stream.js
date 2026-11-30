import { query } from '../db.js';
import { sendTrackAudio } from '../streaming.js';
import { requireAuth, requireAdmin, requireStreamAuth } from '../auth.js';
import {
  getTranscodeCapabilities,
  getTranscodeCacheStats,
  clearTranscodeCache,
} from '../transcode.js';

export default async function streamRoutes(fastify) {
  fastify.get('/api/stream/capabilities', { preHandler: requireAuth }, async () => {
    return getTranscodeCapabilities();
  });

  fastify.get('/api/stream/cache', { preHandler: requireAdmin }, async () => {
    return getTranscodeCacheStats();
  });

  fastify.delete('/api/stream/cache', { preHandler: requireAdmin }, async () => {
    return clearTranscodeCache();
  });

  fastify.get('/api/stream/:id', { preHandler: requireStreamAuth }, async (req, reply) => {
    const { id } = req.params;
    if (!/^[1-9]\d*$/.test(String(id)) || Number(id) > 2147483647) {
      return reply.status(400).send({ error: 'Invalid track ID' });
    }
    const { rows } = await query(
      'SELECT id, file_path, format, bitrate, duration, mtime, audio_hash, missing_since FROM tracks WHERE id = $1',
      [Number(id)],
    );

    if (rows.length === 0 || rows[0].missing_since || !rows[0].file_path) {
      return reply.status(404).send({ error: 'Track not found' });
    }

    return sendTrackAudio(req, reply, rows[0], req.query || {}, { isSubsonic: false });
  });
}

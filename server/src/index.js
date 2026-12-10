import Fastify from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import staticFiles from '@fastify/static';
import fastifyMetrics from 'fastify-metrics';
import fs from 'fs';
import crypto from 'crypto';
import pool, { initDb, query } from './db.js';
import { initCoversDir } from './cover.js';
import { setupCustomMetrics } from './metrics.js';
import { hashPassword, verifyPassword, encryptSubsonicSecret, decryptSubsonicSecret, migrateSubsonicEncryption, ensureJwtSecret } from './auth.js';
import path from 'path';
import { fileURLToPath } from 'url';
import 'dotenv/config';
import { validateSecurityConfig, trustedProxies, safeRequestSerializer } from './security.js';
import { closeNativeScanner } from './native-scanner.js';
import { initTranscoder, shutdownTranscoder } from './transcode.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function seedAdmin() {
  const username = process.env.ADMIN_USERNAME || 'admin';
  const password = process.env.ADMIN_PASSWORD;
  if (!password) {
    console.log('ADMIN_PASSWORD not set — skipping admin user creation. Set ADMIN_PASSWORD to create the initial administrator');
    return;
  }
  const { rows } = await query('SELECT id, is_admin, password_hash, subsonic_secret FROM users WHERE username = $1', [username]);
  if (rows.length > 0) {
    if (!rows[0].is_admin) {
      if (!(await verifyPassword(password, rows[0].password_hash))) throw new Error('ADMIN_PASSWORD does not match the existing account; refusing to promote it');
      await query('UPDATE users SET is_admin = true, auth_version = auth_version + 1 WHERE id = $1', [rows[0].id]);
      console.log(`Admin privileges granted to existing user "${username}"`);
    } else {
      console.log(`Admin user "${username}" already exists`);
    }
    if (
      (process.env.SUBSONIC_ENCRYPTION_KEY || decryptSubsonicSecret(rows[0].subsonic_secret) !== password) &&
      await verifyPassword(password, rows[0].password_hash)
    ) {
      await query('UPDATE users SET subsonic_secret = $1 WHERE id = $2', [encryptSubsonicSecret(password), rows[0].id]);
      console.log(`Subsonic secret updated for "${username}"`);
    }
    return;
  }
  const hash = await hashPassword(password);
  await query(
    'INSERT INTO users (username, password_hash, is_admin, subsonic_secret) VALUES ($1, $2, true, $3)',
    [username, hash, encryptSubsonicSecret(password)]
  );
  console.log(`Admin user "${username}" created`);
}

export async function buildApp() {
  const app = Fastify({
    logger: { serializers: { req: safeRequestSerializer },
      redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers.set-cookie'] },
    trustProxy: trustedProxies(),
  });

  app.setErrorHandler((err, req, reply) => {
    const rawStatus = Number(err?.statusCode);
    const status = Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus < 600 ? rawStatus : 500;
    if (status >= 500) {
      req.log.error(err);
      return reply.status(status).send({ error: 'Internal server error' });
    }
    req.log.warn({ err, statusCode: status }, err?.message || 'Request error');
    return reply.status(status).send({ error: err?.message || 'Request failed' });
  });

  app.addHook('onRequest', async (req, reply) => {
    const reqPath = req.url.split('?')[0];
    if (reqPath !== '/metrics') return;
    const expected = (process.env.METRICS_TOKEN || '').trim();
    if (!expected) return;
    const authHeader = req.headers.authorization;
    const provided = typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
      ? authHeader.slice(7)
      : '';
    const a = Buffer.from(provided);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return reply.status(401).send({ error: 'Unauthorized' });
    }
  });

  app.addHook('preValidation', async (req, reply) => {
    if (req.params?.id !== undefined && (!/^[1-9]\d*$/.test(req.params.id) || Number(req.params.id) > 2147483647)) {
      return reply.status(400).send({ error: 'Invalid ID' });
    }
  });

  const SPA_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob: https:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'none'"],
        imgSrc: ["'self'"],
        mediaSrc: ["'self'"],
        frameAncestors: ["'none'"],
      },
    },
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  });

  app.addHook('onSend', async (req, reply, payload) => {
    if (!req.url.startsWith('/api/') && !req.url.startsWith('/rest/') && req.url !== '/metrics') {
      reply.header('Content-Security-Policy', SPA_CSP);
    }
    return payload;
  });

  const corsOrigin = process.env.CORS_ORIGIN
    ? process.env.CORS_ORIGIN.split(',').map((s) => s.trim()).filter(Boolean)
    : false;

  await app.register(cors, {
    origin: corsOrigin,
    credentials: false,
  });

  await app.register(rateLimit, {
    max: 300,
    timeWindow: '1 minute',
    allowList: (req) => {
      return (
        req.url === '/metrics' ||
        req.url === '/api/health' ||
        req.url.startsWith('/rest/') ||
        req.url.startsWith('/api/stream/')
      );
    },
  });

  await app.register(fastifyMetrics, { endpoint: '/metrics' });
  setupCustomMetrics(app);
  await initTranscoder(app.log);
  app.addHook('onClose', async () => { await shutdownTranscoder(); });

  app.get('/api/health', async () => ({
    status: 'ok',
    timestamp: new Date().toISOString(),
    version: '0.1.0',
  }));

  const clientDist = path.resolve(__dirname, '../../client/dist');
  if (fs.existsSync(clientDist)) {
    await app.register(staticFiles, {
      root: clientDist,
      prefix: '/',
      wildcard: false,
    });
  }

  const { default: browse } = await import('./routes/browse.js');
  const { default: stream } = await import('./routes/stream.js');
  const { default: tracks } = await import('./routes/tracks.js');
  const { default: scan } = await import('./routes/scan.js');
  const { default: tags } = await import('./routes/tags.js');
  const { default: cover } = await import('./routes/cover.js');
  const { default: spotify } = await import('./routes/spotify.js');
  const { default: auth } = await import('./routes/auth.js');
  const { default: subsonic } = await import('./routes/subsonic.js');
  const { default: playlists } = await import('./routes/playlists.js');

  await browse(app);
  await stream(app);
  await tracks(app);
  await scan(app);
  await tags(app);
  await cover(app);
  await spotify(app);
  await auth(app);
  await subsonic(app);
  await playlists(app);
  const { default: lastfm } = await import('./routes/lastfm.js');
  await app.register(lastfm);
  const { initLastfmEncryption, startWorker } = await import('./services/lastfm.js');
  await initLastfmEncryption().catch(() => {});
  let stopLastfm;
  app.addHook('onListen', async () => { stopLastfm = startWorker(app.log); });
  app.addHook('onClose', async () => { await stopLastfm?.(); });

  if (fs.existsSync(clientDist)) {
    app.setNotFoundHandler(async (req, reply) => {
      if (!req.url.startsWith('/api/') && !req.url.startsWith('/rest/')) {
        return reply.sendFile('index.html');
      }
      return reply.status(404).send({ error: 'Not found' });
    });
  }

  app.get('/api/ready', async (req, reply) => {
    try { await query('SELECT 1'); return { status: 'ok' }; }
    catch { return reply.status(503).send({ status: 'unavailable' }); }
  });
  return app;
}

async function main() {
  if ((process.env.JWT_SECRET || '').trim()) {
    validateSecurityConfig();
  }
  await initDb();
  const jwtSecret = await ensureJwtSecret();
  validateSecurityConfig({ ...process.env, JWT_SECRET: jwtSecret });
  await migrateSubsonicEncryption();
  const { initLastfmEncryption } = await import('./services/lastfm.js');
  await initLastfmEncryption();
  await initCoversDir();
  await seedAdmin();
  const app = await buildApp();
  const port = parseInt(process.env.PORT || '4000', 10);
  const host = process.env.HOST || '0.0.0.0';
  let shuttingDown = false;
  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log?.info?.(`Received ${signal}, shutting down`);
    const forceTimer = setTimeout(() => {
      app.log?.error?.('Graceful shutdown timed out, forcing exit');
      process.exit(1);
    }, 10000);
    forceTimer.unref();
    try {
      await app.close();
      await closeNativeScanner();
      await pool.end();
      clearTimeout(forceTimer);
      process.exit(0);
    } catch (err) {
      clearTimeout(forceTimer);
      app.log?.error?.(err, 'Error during graceful shutdown');
      process.exit(1);
    }
  }
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.once(signal, () => { shutdown(signal); });
  }
  await app.listen({ port, host });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => { console.error(err.message); process.exit(1); });
}

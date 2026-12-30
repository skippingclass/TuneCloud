import { query, transaction } from '../db.js';
import {
  hashPassword,
  verifyPassword,
  signToken,
  sessionUser,
  bearerToken,
  validPassword,
  setStreamCookie,
  clearStreamCookie,
  requireAdmin,
  encryptSubsonicSecret,
  needsSubsonicSecretRefresh,
} from '../auth.js';
import {
  acquireAuthAttemptSlot,
  recordLoginFailure,
  recordIpAuthFailure,
} from '../security.js';

// Precomputed cost-10 bcrypt hash used to equalize login latency for unknown usernames.
const DUMMY_PASSWORD_HASH = '$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';
const ADMIN_MUTATION_LOCK_ID = 94728133;

function httpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

export default async function authRoutes(fastify) {
  fastify.post('/api/auth/register', { preHandler: requireAdmin }, async (req, reply) => {
    const { username, password } = req.body || {};
    if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
      return reply.status(400).send({ error: 'username and password required' });
    }

    const cleanUsername = username.trim();
    if (cleanUsername.length < 3 || cleanUsername.length > 32 || !/^[a-zA-Z0-9_\-.]+$/.test(cleanUsername)) {
      return reply.status(400).send({ error: 'Username must be 3-32 characters (letters, numbers, _, -, .)' });
    }

    if (!validPassword(password)) {
      return reply.status(400).send({ error: 'Password must be at least 8 characters and at most 72 UTF-8 bytes' });
    }

    const existing = await query('SELECT id FROM users WHERE username = $1', [cleanUsername]);
    if (existing.rows.length > 0) {
      return reply.status(409).send({ error: 'Username already exists' });
    }

    const passwordHash = await hashPassword(password);
    try {
      const { rows } = await query(
        'INSERT INTO users (username, password_hash, subsonic_secret) VALUES ($1, $2, $3) RETURNING id',
        [cleanUsername, passwordHash, encryptSubsonicSecret(password)]
      );
      return { success: true, id: rows[0]?.id, username: cleanUsername };
    } catch (err) {
      if (err?.code === '23505') {
        return reply.status(409).send({ error: 'Username already exists' });
      }
      throw err;
    }
  });

  fastify.post(
    '/api/auth/login',
    {
      config: {
        rateLimit: {
          max: 5,
          timeWindow: '1 minute',
        },
      },
    },
    async (req, reply) => {
      const { username, password } = req.body || {};
      if (!username || !password || typeof username !== 'string' || typeof password !== 'string') {
        return reply.status(400).send({ error: 'username and password required' });
      }

      if (!validPassword(password, 1)) return reply.status(401).send({ error: 'Invalid username or password' });
      const cleanUsername = username.trim();
      const releaseSlot = acquireAuthAttemptSlot(cleanUsername, req.ip);
      if (!releaseSlot) {
        return reply.status(429).send({ error: 'Too many login attempts for this account' });
      }

      try {
        const { rows } = await query('SELECT * FROM users WHERE username = $1', [cleanUsername]);
        if (rows.length === 0) {
          await verifyPassword(password, DUMMY_PASSWORD_HASH).catch(() => {});
          recordLoginFailure(cleanUsername);
          recordIpAuthFailure(req.ip);
          return reply.status(401).send({ error: 'Invalid username or password' });
        }

        const user = rows[0];
        const valid = await verifyPassword(password, user.password_hash);
        if (!valid) {
          recordLoginFailure(cleanUsername);
          recordIpAuthFailure(req.ip);
          return reply.status(401).send({ error: 'Invalid username or password' });
        }

        // Backfill (or refresh after JWT_SECRET/SUBSONIC_ENCRYPTION_KEY rotation) the Subsonic secret.
        if (needsSubsonicSecretRefresh(user.subsonic_secret, password)) {
          await query('UPDATE users SET subsonic_secret = $1 WHERE id = $2', [
            encryptSubsonicSecret(password),
            user.id,
          ]);
        }

        const token = signToken(user);
        setStreamCookie(req, reply, user);
        return { token, user: { id: user.id, username: user.username, is_admin: user.is_admin } };
      } finally {
        releaseSlot();
      }
    }
  );

  fastify.get('/api/auth/me', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const token = bearerToken(req);
    if (!token) return { authenticated: false };
    try {
      const user = await sessionUser(token);
      if (!user) { clearStreamCookie(req, reply); return { authenticated: false }; }
      setStreamCookie(req, reply, user);
      return { authenticated: true, user: { id: user.id, username: user.username, is_admin: user.is_admin } };
    } catch (err) {
      if (['JsonWebTokenError', 'TokenExpiredError', 'NotBeforeError'].includes(err.name) || err.message === 'Invalid session') {
        clearStreamCookie(req, reply);
        return { authenticated: false };
      }
      return reply.status(503).send({ error: 'Authentication temporarily unavailable' });
    }
  });

  fastify.post('/api/auth/logout', { preHandler: async (req, reply) => {
    // Clear even when the supplied access token is already expired.
    clearStreamCookie(req, reply);
    const { requireAuth } = await import('../auth.js');
    return requireAuth(req, reply);
  } }, async (req) => {
    await query('UPDATE users SET auth_version = auth_version + 1 WHERE id = $1', [req.user.id]);
    return { success: true };
  });

  fastify.get('/api/auth/users', { preHandler: requireAdmin }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { rows } = await query('SELECT id, username, is_admin, created_at FROM users ORDER BY created_at ASC');
    return rows.map((r) => ({
      id: r.id,
      username: r.username,
      is_admin: r.is_admin,
      created_at: r.created_at,
    }));
  });

  fastify.put('/api/auth/users/:id/password', { preHandler: requireAdmin }, async (req, reply) => {
    const { id } = req.params;
    const { password } = req.body || {};
    if (!password || !validPassword(password)) {
      return reply.status(400).send({ error: 'Password must be at least 8 characters and at most 72 UTF-8 bytes' });
    }
    const hash = await hashPassword(password);
    const enc = encryptSubsonicSecret(password);
    const res = await query(
      'UPDATE users SET password_hash = $1, subsonic_secret = $2, auth_version = auth_version + 1 WHERE id = $3 RETURNING id, username, is_admin',
      [hash, enc, id]
    );
    if (res.rows.length === 0) return reply.status(404).send({ error: 'User not found' });
    return { success: true, message: 'Password updated', user: res.rows[0] };
  });

  fastify.patch('/api/auth/users/:id/admin', { preHandler: requireAdmin }, async (req, reply) => {
    const { id } = req.params;
    const { is_admin } = req.body || {};
    const rawId = String(id || '');
    const userId = /^[1-9]\d*$/.test(rawId) ? Number(rawId) : NaN;
    if (!Number.isSafeInteger(userId) || userId <= 0 || userId > 2147483647) {
      return reply.status(400).send({ error: 'Invalid user ID' });
    }
    if (typeof is_admin !== 'boolean') return reply.status(400).send({ error: 'is_admin must be a boolean' });
    if (req.user?.id === userId && !is_admin) {
      return reply.status(400).send({ error: 'Cannot remove admin privileges from yourself' });
    }
    try {
      const updated = await transaction(async (client) => {
        await client.query('SELECT pg_advisory_xact_lock($1)', [ADMIN_MUTATION_LOCK_ID]);
        const callerRes = await client.query(
          'SELECT is_admin, auth_version FROM users WHERE id = $1',
          [req.user.id]
        );
        const caller = callerRes.rows[0];
        if (!caller || !caller.is_admin || caller.auth_version !== req.user.auth_version) {
          throw httpError(403, 'Admin access required');
        }
        const targetRes = await client.query(
          'SELECT is_admin FROM users WHERE id = $1 FOR UPDATE',
          [userId]
        );
        const target = targetRes.rows[0];
        if (!target) {
          throw httpError(404, 'User not found');
        }
        if (target.is_admin && !is_admin) {
          const countRes = await client.query(
            'SELECT COUNT(*)::int AS count FROM users WHERE is_admin = true AND id <> $1',
            [userId]
          );
          if ((countRes.rows[0]?.count || 0) === 0) {
            throw httpError(409, 'Cannot remove the last administrator');
          }
        }
        const res = await client.query(
          'UPDATE users SET is_admin = $1, auth_version = auth_version + 1 WHERE id = $2 RETURNING id, username, is_admin',
          [is_admin, userId]
        );
        return res.rows[0];
      });
      return { success: true, user: updated };
    } catch (err) {
      if (err?.statusCode) {
        return reply.status(err.statusCode).send({ error: err.message });
      }
      throw err;
    }
  });

  fastify.delete('/api/auth/users/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const { id } = req.params;
    const rawId = String(id || '');
    const userId = /^[1-9]\d*$/.test(rawId) ? Number(rawId) : NaN;
    if (!Number.isSafeInteger(userId) || userId <= 0 || userId > 2147483647) {
      return reply.status(400).send({ error: 'Invalid user ID' });
    }
    if (req.user?.id === userId) return reply.status(400).send({ error: 'Cannot delete your own account' });
    try {
      const deleted = await transaction(async (client) => {
        await client.query('SELECT pg_advisory_xact_lock($1)', [ADMIN_MUTATION_LOCK_ID]);
        const callerRes = await client.query(
          'SELECT is_admin, auth_version FROM users WHERE id = $1',
          [req.user.id]
        );
        const caller = callerRes.rows[0];
        if (!caller || !caller.is_admin || caller.auth_version !== req.user.auth_version) {
          throw httpError(403, 'Admin access required');
        }
        const targetRes = await client.query(
          'SELECT id, username, is_admin FROM users WHERE id = $1 FOR UPDATE',
          [userId]
        );
        const target = targetRes.rows[0];
        if (!target) {
          throw httpError(404, 'User not found');
        }
        if (target.is_admin) {
          const countRes = await client.query(
            'SELECT COUNT(*)::int AS count FROM users WHERE is_admin = true AND id <> $1',
            [userId]
          );
          if ((countRes.rows[0]?.count || 0) === 0) {
            throw httpError(409, 'Cannot delete the last administrator');
          }
        }
        const res = await client.query('DELETE FROM users WHERE id = $1 RETURNING id, username', [userId]);
        return res.rows[0];
      });
      return { success: true, message: `User "${deleted.username}" deleted` };
    } catch (err) {
      if (err?.statusCode) {
        return reply.status(err.statusCode).send({ error: err.message });
      }
      throw err;
    }
  });
}

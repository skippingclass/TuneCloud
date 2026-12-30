import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';

const databaseUrl = process.env.TEST_DATABASE_URL;

test('BUG-03: concurrent web logins cannot bypass account lockout via TOCTOU race and slots release on success', { skip: !databaseUrl }, async () => {
  const admin = new pg.Pool({ connectionString: databaseUrl });
  const schema = 'auth_race_' + crypto.randomBytes(8).toString('hex');
  await admin.query(`CREATE SCHEMA ${schema}`);
  const url = new URL(databaseUrl);
  url.searchParams.set('options', `-c search_path=${schema}`);
  process.env.DATABASE_URL = url.toString();
  process.env.DOTENV_CONFIG_PATH = '/dev/null';
  process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tunecloud-auth-race-'));
  process.env.MUSIC_DIR = dir;
  process.env.COVERS_DIR = path.join(dir, 'covers');
  await fs.mkdir(process.env.COVERS_DIR);

  const { default: pool, initDb, query } = await import('../src/db.js');
  const auth = await import('../src/auth.js');
  const { buildApp } = await import('../src/index.js');

  let app;
  try {
    await initDb();
    app = await buildApp();
    app.log.level = 'silent';

    const raceUser = `race_${crypto.randomBytes(4).toString('hex')}`;
    const goodUser = `good_${crypto.randomBytes(4).toString('hex')}`;
    const correctPassword = 'correct-password-123';

    await query(
      `INSERT INTO users (username, password_hash, is_admin, subsonic_secret)
       VALUES ($1, $2, true, $3), ($4, $5, false, $6)`,
      [
        raceUser,
        await auth.hashPassword(correctPassword),
        auth.encryptSubsonicSecret(correctPassword),
        goodUser,
        await auth.hashPassword(correctPassword),
        auth.encryptSubsonicSecret(correctPassword),
      ]
    );

    const beforeCounts = (await query(
      'SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE is_admin)::int AS admins FROM users'
    )).rows[0];

    // Send 20 simultaneous invalid login attempts across distinct IPs to isolate per-account lockout.
    const responses = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        app.inject({
          method: 'POST',
          url: '/api/auth/login',
          remoteAddress: `198.51.100.${i + 1}`,
          payload: { username: raceUser, password: 'wrong-password-123' },
        })
      )
    );

    const statusCounts = new Map();
    for (const res of responses) {
      statusCounts.set(res.statusCode, (statusCounts.get(res.statusCode) || 0) + 1);
    }

    assert.equal(statusCounts.get(500) || 0, 0, 'Must never return 500 under concurrent logins');
    const unauthorizedCount = statusCounts.get(401) || 0;
    const throttledCount = statusCounts.get(429) || 0;
    assert.ok(unauthorizedCount <= 10, `Expected at most 10 401 responses, got ${unauthorizedCount}`);
    assert.ok(throttledCount >= 10, `Expected at least 10 429 responses, got ${throttledCount}`);
    assert.equal(unauthorizedCount + throttledCount, 20, 'All responses must be either 401 or 429');

    const afterCounts = (await query(
      'SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE is_admin)::int AS admins FROM users'
    )).rows[0];
    assert.deepEqual(afterCounts, beforeCounts);

    // Verify successful login releases the slot cleanly so subsequent logins succeed.
    for (let i = 0; i < 3; i++) {
      const ok = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        remoteAddress: `203.0.113.${i + 10}`,
        payload: { username: goodUser, password: correctPassword },
      });
      assert.equal(ok.statusCode, 200, ok.body);
      assert.ok(ok.json().token);
    }
  } finally {
    if (app) await app.close();
    await pool.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

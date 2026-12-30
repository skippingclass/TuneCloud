import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';

const databaseUrl = process.env.TEST_DATABASE_URL;

test('BUG-14: concurrent admin demotion/deletion cannot leave the system with zero administrators', { skip: !databaseUrl }, async () => {
  const admin = new pg.Pool({ connectionString: databaseUrl });
  const schema = 'admin_race_' + crypto.randomBytes(8).toString('hex');
  await admin.query(`CREATE SCHEMA ${schema}`);
  const url = new URL(databaseUrl);
  url.searchParams.set('options', `-c search_path=${schema}`);
  process.env.DATABASE_URL = url.toString();
  process.env.DOTENV_CONFIG_PATH = '/dev/null';
  process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tunecloud-admin-race-'));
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

    const pw = 'admin-race-password-123';
    const hash = await auth.hashPassword(pw);
    const enc = auth.encryptSubsonicSecret(pw);

    const createAdmin = async (username) => {
      const { rows } = await query(
        'INSERT INTO users (username, password_hash, is_admin, subsonic_secret) VALUES ($1, $2, true, $3) RETURNING *',
        [username, hash, enc]
      );
      return rows[0];
    };

    const loginAs = async (username, ipSuffix) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        remoteAddress: `198.51.100.${ipSuffix}`,
        payload: { username, password: pw },
      });
      assert.equal(res.statusCode, 200, res.body);
      return { token: res.json().token, user: res.json().user };
    };

    const adminCount = async () =>
      (await query('SELECT COUNT(*)::int AS count FROM users WHERE is_admin = true')).rows[0].count;

    // Hold the advisory lock briefly so both concurrent requests pass requireAdmin and genuinely race inside the transaction.
    const runSimultaneousInsideLock = async (fnA, fnB) => {
      const barrier = await pool.connect();
      try {
        await barrier.query('BEGIN');
        await barrier.query('SELECT pg_advisory_xact_lock($1)', [94728133]);
        const pA = fnA();
        const pB = fnB();
        await new Promise((r) => setTimeout(r, 60));
        await barrier.query('ROLLBACK');
        return await Promise.all([pA, pB]);
      } finally {
        barrier.release();
      }
    };

    // 1. Mutual concurrent PATCH demotion between Admin A and Admin B
    const aRow = await createAdmin('admin_a');
    const bRow = await createAdmin('admin_b');
    const loginA = await loginAs('admin_a', 1);
    const loginB = await loginAs('admin_b', 2);

    const [demoteB, demoteA] = await runSimultaneousInsideLock(
      () => app.inject({
        method: 'PATCH',
        url: `/api/auth/users/${bRow.id}/admin`,
        headers: { authorization: `Bearer ${loginA.token}` },
        payload: { is_admin: false },
      }),
      () => app.inject({
        method: 'PATCH',
        url: `/api/auth/users/${aRow.id}/admin`,
        headers: { authorization: `Bearer ${loginB.token}` },
        payload: { is_admin: false },
      })
    );

    const patchStatuses = [demoteB.statusCode, demoteA.statusCode].sort((x, y) => x - y);
    assert.equal(patchStatuses[0], 200, `Expected exactly one 200, got ${patchStatuses.join(',')}`);
    assert.ok(
      patchStatuses[1] === 403 || patchStatuses[1] === 409,
      `Expected second concurrent demotion to fail with 403 or 409, got ${patchStatuses[1]}`
    );
    assert.equal(await adminCount(), 1, 'Exactly one administrator must remain after mutual demotion');

    // Determine surviving admin and re-promote the other for the remaining checks
    const survivor = demoteB.statusCode === 200 ? { id: aRow.id, username: 'admin_a', token: loginA.token } : { id: bRow.id, username: 'admin_b', token: loginB.token };
    const demoted = demoteB.statusCode === 200 ? { id: bRow.id, username: 'admin_b' } : { id: aRow.id, username: 'admin_a' };

    // Self-demotion and self-delete are rejected with 400
    const selfDemote = await app.inject({
      method: 'PATCH',
      url: `/api/auth/users/${survivor.id}/admin`,
      headers: { authorization: `Bearer ${survivor.token}` },
      payload: { is_admin: false },
    });
    assert.equal(selfDemote.statusCode, 400);

    const selfDelete = await app.inject({
      method: 'DELETE',
      url: `/api/auth/users/${survivor.id}`,
      headers: { authorization: `Bearer ${survivor.token}` },
    });
    assert.equal(selfDelete.statusCode, 400);

    // Re-promote the demoted user -> now 2 admins again; single admin can cleanly demote the other
    const promoteRes = await app.inject({
      method: 'PATCH',
      url: `/api/auth/users/${demoted.id}/admin`,
      headers: { authorization: `Bearer ${survivor.token}` },
      payload: { is_admin: true },
    });
    assert.equal(promoteRes.statusCode, 200);
    assert.equal(await adminCount(), 2);

    const singleDemote = await app.inject({
      method: 'PATCH',
      url: `/api/auth/users/${demoted.id}/admin`,
      headers: { authorization: `Bearer ${survivor.token}` },
      payload: { is_admin: false },
    });
    assert.equal(singleDemote.statusCode, 200);
    assert.equal(await adminCount(), 1);

    // Re-promote and test mutual concurrent DELETE
    const rePromote = await app.inject({
      method: 'PATCH',
      url: `/api/auth/users/${demoted.id}/admin`,
      headers: { authorization: `Bearer ${survivor.token}` },
      payload: { is_admin: true },
    });
    assert.equal(rePromote.statusCode, 200);

    const freshA = await loginAs('admin_a', 3);
    const freshB = await loginAs('admin_b', 4);

    const [delB, delA] = await runSimultaneousInsideLock(
      () => app.inject({
        method: 'DELETE',
        url: `/api/auth/users/${bRow.id}`,
        headers: { authorization: `Bearer ${freshA.token}` },
      }),
      () => app.inject({
        method: 'DELETE',
        url: `/api/auth/users/${aRow.id}`,
        headers: { authorization: `Bearer ${freshB.token}` },
      })
    );

    const delStatuses = [delB.statusCode, delA.statusCode].sort((x, y) => x - y);
    assert.equal(delStatuses[0], 200, `Expected exactly one 200 on mutual DELETE, got ${delStatuses.join(',')}`);
    assert.ok(
      delStatuses[1] === 403 || delStatuses[1] === 409,
      `Expected second concurrent DELETE to fail with 403 or 409, got ${delStatuses[1]}`
    );
    assert.equal(await adminCount(), 1, 'Exactly one administrator must remain after mutual DELETE');
  } finally {
    if (app) await app.close();
    await pool.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

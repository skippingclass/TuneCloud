import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';

const databaseUrl = process.env.TEST_DATABASE_URL;

test('BUG-12: legacy track_lyrics.offset_ms never leaks across users and migration 027 clears legacy values', { skip: !databaseUrl }, async () => {
  const admin = new pg.Pool({ connectionString: databaseUrl });
  const schema = 'lyrics_offset_' + crypto.randomBytes(8).toString('hex');
  await admin.query(`CREATE SCHEMA ${schema}`);
  const url = new URL(databaseUrl);
  url.searchParams.set('options', `-c search_path=${schema}`);
  process.env.DATABASE_URL = url.toString();
  process.env.DOTENV_CONFIG_PATH = '/dev/null';
  process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tunecloud-lyrics-offset-'));
  process.env.MUSIC_DIR = dir;
  process.env.COVERS_DIR = path.join(dir, 'covers');
  await fs.mkdir(process.env.COVERS_DIR);

  const { default: pool, initDb, query } = await import('../src/db.js');
  const { runMigrations } = await import('../src/migrations/runner.js');
  const auth = await import('../src/auth.js');
  const { loadTrackMetaForLyrics } = await import('../src/lyrics-cache.js');
  const { buildApp } = await import('../src/index.js');

  let app;
  try {
    await initDb();
    app = await buildApp();
    app.log.level = 'silent';

    const pass = 'offset-pass-123';
    const user1 = (await query(
      `INSERT INTO users (username, password_hash, is_admin, subsonic_secret)
       VALUES ('offset_u1', $1, false, $2) RETURNING *`,
      [await auth.hashPassword(pass), auth.encryptSubsonicSecret(pass)]
    )).rows[0];
    const user2 = (await query(
      `INSERT INTO users (username, password_hash, is_admin, subsonic_secret)
       VALUES ('offset_u2', $1, false, $2) RETURNING *`,
      [await auth.hashPassword(pass), auth.encryptSubsonicSecret(pass)]
    )).rows[0];

    const headers1 = { authorization: `Bearer ${auth.signToken(user1)}` };
    const headers2 = { authorization: `Bearer ${auth.signToken(user2)}` };
    const subGet = (username, endpoint, params) => {
      const salt = 'off';
      const t = crypto.createHash('md5').update(pass + salt).digest('hex');
      const qs = new URLSearchParams({ u: username, s: salt, t, f: 'json', c: 'test', v: '1.16.1', ...params });
      return app.inject(`/rest/${endpoint}?${qs}`);
    };

    const track = (await query(
      `INSERT INTO tracks (file_path, file_name, title, format, duration)
       VALUES ('/virtual/offset-test.mp3', 'offset-test.mp3', 'Offset Song', 'mp3', 180)
       RETURNING id`
    )).rows[0];

    const meta = await loadTrackMetaForLyrics(track.id);
    assert.ok(meta?.lyrics_key);

    // Insert a shared track_lyrics row with legacy non-zero offset_ms = 500
    await query(
      `INSERT INTO track_lyrics (track_id, synced, type, lyrics, source, metadata_key, offset_ms, manual_override)
       VALUES ($1, true, 'line', $2, 'lrclib', $3, 500, false)`,
      [track.id, '[00:01.00] First line\n[00:04.00] Second line', meta.lyrics_key]
    );

    // 1. Neither /api/lyrics nor OpenSubsonic getLyricsBySongId uses legacy track_lyrics.offset_ms
    const webRes1 = await app.inject({ url: `/api/lyrics?id=${track.id}`, headers: headers1 });
    assert.equal(webRes1.statusCode, 200, webRes1.body);
    assert.equal(webRes1.json().offsetMs, 0, 'Web /api/lyrics must return offsetMs=0 when user has no user_track_lyrics row');

    const subRes1 = await subGet('offset_u1', 'getLyricsBySongId', { id: String(track.id) });
    assert.equal(subRes1.statusCode, 200);
    const lines1 = subRes1.json()['subsonic-response'].lyricsList.structuredLyrics[0].line;
    assert.equal(lines1[0].start, 1000, 'OpenSubsonic must not apply legacy track_lyrics.offset_ms');

    // 2. Per-user offset applies only to that user and resets to 0 after DELETE /api/lyrics/override/:trackId
    const putOffset = await app.inject({
      method: 'PUT',
      url: '/api/lyrics/offset',
      headers: headers1,
      payload: { trackId: track.id, offsetMs: 300 },
    });
    assert.equal(putOffset.statusCode, 200);
    assert.equal(putOffset.json().offsetMs, 300);

    assert.equal((await app.inject({ url: `/api/lyrics?id=${track.id}`, headers: headers1 })).json().offsetMs, 300);
    assert.equal((await app.inject({ url: `/api/lyrics?id=${track.id}`, headers: headers2 })).json().offsetMs, 0);

    const subWithUserOffset = (await subGet('offset_u1', 'getLyricsBySongId', { id: String(track.id) })).json()['subsonic-response'];
    assert.equal(subWithUserOffset.lyricsList.structuredLyrics[0].line[0].start, 1300);

    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/lyrics/override/${track.id}`,
      headers: headers1,
    });
    assert.equal(delRes.statusCode, 200);

    assert.equal((await app.inject({ url: `/api/lyrics?id=${track.id}`, headers: headers1 })).json().offsetMs, 0);
    const subAfterDelete = (await subGet('offset_u1', 'getLyricsBySongId', { id: String(track.id) })).json()['subsonic-response'];
    assert.equal(subAfterDelete.lyricsList.structuredLyrics[0].line[0].start, 1000);

    // 3. Verify migration 027 is registered and zeroes any legacy non-zero track_lyrics.offset_ms rows
    const appliedRow = await query(
      "SELECT version FROM schema_migrations WHERE version = '027_clear_legacy_track_lyrics_offsets.sql'"
    );
    assert.equal(appliedRow.rowCount, 1, 'Migration 027 must be applied by initDb()');

    // Re-apply migration 027 against a legacy non-zero offset_ms row
    await query('UPDATE track_lyrics SET offset_ms = 500 WHERE track_id = $1', [track.id]);
    await query("DELETE FROM schema_migrations WHERE version = '027_clear_legacy_track_lyrics_offsets.sql'");
    await runMigrations(pool);

    const clearedOffset = (await query('SELECT offset_ms FROM track_lyrics WHERE track_id = $1', [track.id])).rows[0].offset_ms;
    assert.equal(clearedOffset, 0, 'Migration 027 must clear legacy track_lyrics.offset_ms to 0');
  } finally {
    if (app) await app.close();
    await pool.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

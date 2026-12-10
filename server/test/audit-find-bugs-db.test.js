import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';

const databaseUrl = process.env.TEST_DATABASE_URL;

test('Audit find-bugs DB/HTTP integration regressions (Phases A-D)', { skip: !databaseUrl }, async (t) => {
  const admin = new pg.Pool({ connectionString: databaseUrl });
  const schema = 'audit_fb_' + crypto.randomBytes(6).toString('hex');
  await admin.query(`CREATE SCHEMA ${schema}`);
  const url = new URL(databaseUrl);
  url.searchParams.set('options', `-c search_path=${schema}`);
  process.env.DATABASE_URL = url.toString();
  process.env.DOTENV_CONFIG_PATH = '/dev/null';
  process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
  process.env.METRICS_TOKEN = 'secret-metrics-token-123';
  process.env.TAG_EDITING_ENABLED = 'true';
  process.env.LASTFM_API_KEY = 'a'.repeat(32);
  process.env.LASTFM_API_SECRET = 'b'.repeat(32);

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tunecloud-audit-fb-'));
  const musicDir = path.join(dir, 'music');
  const coversDir = path.join(dir, 'covers');
  await fs.mkdir(musicDir, { recursive: true });
  await fs.mkdir(coversDir, { recursive: true });
  process.env.MUSIC_DIR = musicDir;
  process.env.COVERS_DIR = coversDir;

  const { default: pool, initDb, query } = await import('../src/db.js');
  const auth = await import('../src/auth.js');
  const { appendTracks, MAX_PLAYLIST_TRACKS } = await import('../src/services/playlists.js');
  const { processAccount, encryptSession, initLastfmEncryption } = await import('../src/services/lastfm.js');
  let app;

  try {
    await initDb();
    await initLastfmEncryption();
    app = await (await import('../src/index.js')).buildApp();
    app.log.level = 'silent';

    const adminPass = 'admin-fb-pass-1';
    const userPass = 'user-fb-pass-1';
    const adminUser = (
      await query(
        'INSERT INTO users(username, password_hash, is_admin, subsonic_secret) VALUES($1, $2, true, $3) RETURNING *',
        ['admin_fb', await auth.hashPassword(adminPass), auth.encryptSubsonicSecret(adminPass)]
      )
    ).rows[0];
    const regularUser = (
      await query(
        'INSERT INTO users(username, password_hash, is_admin, subsonic_secret) VALUES($1, $2, false, $3) RETURNING *',
        ['user_fb', await auth.hashPassword(userPass), auth.encryptSubsonicSecret(userPass)]
      )
    ).rows[0];

    const adminHeaders = { authorization: `Bearer ${auth.signToken(adminUser)}` };
    const userHeaders = { authorization: `Bearer ${auth.signToken(regularUser)}` };
    const subParams = (username, pass, extra = {}) => {
      const salt = 'fb1';
      const token = crypto.createHash('md5').update(pass + salt).digest('hex');
      return new URLSearchParams({ u: username, s: salt, t: token, f: 'json', c: 'AuditFB', v: '1.16.1', ...extra });
    };

    const track = (
      await query(
        "INSERT INTO tracks(file_path, file_name, title, format, duration) VALUES('/virtual/fb1.flac', 'fb1.flac', 'Track One', 'flac', 200) RETURNING *"
      )
    ).rows[0];

    await t.test('L-5: /metrics requires Bearer METRICS_TOKEN when configured', async () => {
      assert.equal((await app.inject('/metrics')).statusCode, 401);
      assert.equal((await app.inject({ url: '/metrics', headers: { authorization: 'Bearer wrong' } })).statusCode, 401);
      const ok = await app.inject({ url: '/metrics', headers: { authorization: 'Bearer secret-metrics-token-123' } });
      assert.equal(ok.statusCode, 200);
    });

    await t.test('M-1 / M-3: sort=constructor safely falls back and duplicate query params return 400', async () => {
      const proto = await app.inject({ url: '/api/tracks?sort=constructor', headers: userHeaders });
      assert.equal(proto.statusCode, 200);

      const dup = await app.inject({ url: '/api/tracks?q=a&q=b', headers: userHeaders });
      assert.equal(dup.statusCode, 400);

      const badBrowse = await app.inject({ url: '/api/browse/dirs?dir=a&dir=b', headers: userHeaders });
      assert.equal(badBrowse.statusCode, 400);

      const badArtistName = await app.inject({ url: '/api/artists/by-name?name=', headers: userHeaders });
      assert.equal(badArtistName.statusCode, 400);
    });

    await t.test('M-2: malformed POST /api/scan/covers albumIds returns 400 and does NOT stick full-job lock', async () => {
      const badObj = await app.inject({
        method: 'POST',
        url: '/api/scan/covers',
        headers: adminHeaders,
        payload: { albumIds: { nested: true } },
      });
      assert.equal(badObj.statusCode, 400);

      const bad1 = await app.inject({
        method: 'POST',
        url: '/api/scan/covers',
        headers: adminHeaders,
        payload: { albumIds: ['not-an-id'] },
      });
      assert.equal(bad1.statusCode, 400);

      // Lock must still be free (not 409)
      const bad2 = await app.inject({
        method: 'POST',
        url: '/api/scan/covers',
        headers: adminHeaders,
        payload: { albumId: -5 },
      });
      assert.equal(bad2.statusCode, 400);
    });

    await t.test('H-2: OpenSubsonic rejects oversized savePlayQueue / scrobble / star batches', async () => {
      const oversizedQueue = subParams('user_fb', userPass);
      for (let i = 0; i < 5001; i++) oversizedQueue.append('id', String(track.id));
      const qRes = await app.inject({
        method: 'POST',
        url: '/rest/savePlayQueue',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        payload: oversizedQueue.toString(),
      });
      assert.equal(qRes.json()['subsonic-response'].status, 'failed');

      const oversizedScrobble = subParams('user_fb', userPass);
      for (let i = 0; i < 501; i++) oversizedScrobble.append('id', String(track.id));
      const sRes = await app.inject({
        method: 'POST',
        url: '/rest/scrobble',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        payload: oversizedScrobble.toString(),
      });
      assert.equal(sRes.json()['subsonic-response'].status, 'failed');

      const oversizedStar = subParams('user_fb', userPass);
      for (let i = 0; i < 1001; i++) oversizedStar.append('id', String(i + 1));
      const starRes = await app.inject({
        method: 'POST',
        url: '/rest/star',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        payload: oversizedStar.toString(),
      });
      assert.equal(starRes.json()['subsonic-response'].status, 'failed');
    });

    await t.test('M-4: appendTracks enforces MAX_PLAYLIST_TRACKS cap under lock', async () => {
      const playlist = (
        await query("INSERT INTO playlists(name, owner_id) VALUES('Huge', $1) RETURNING id", [regularUser.id])
      ).rows[0];
      const client = await pool.connect();
      try {
        const tooMany = Array.from({ length: MAX_PLAYLIST_TRACKS + 1 }, () => track.id);
        await assert.rejects(
          () => appendTracks(client, playlist.id, tooMany),
          (err) => err?.statusCode === 400
        );
      } finally {
        client.release();
      }
    });

    await t.test('M-5: Last.fm outbox leasing prevents double-delivery across concurrent processAccount calls', async () => {
      const connectionId = crypto.randomUUID();
      const eventId = crypto.randomUUID();
      await query(
        `INSERT INTO lastfm_accounts(user_id, connection_id, username, session_secret, enabled, needs_reauth)
         VALUES($1, $2, 'fb_lfm', $3, true, false)`,
        [regularUser.id, connectionId, encryptSession('old-session-key')]
      );
      await query(
        `INSERT INTO lastfm_outbox(user_id, connection_id, event_id, track_id, payload, status, next_attempt_at)
         VALUES($1, $2, $3, $4, $5::jsonb, 'pending', NOW() - INTERVAL '1 minute')`,
        [
          regularUser.id,
          connectionId,
          eventId,
          track.id,
          JSON.stringify({ artist: 'Artist', track: 'Track One', timestamp: 1700000000 }),
        ]
      );

      let deliveries = 0;
      let releaseFirst;
      const firstStarted = new Promise((resolve) => {
        releaseFirst = resolve;
      });
      let finishFirst;
      const firstBlocker = new Promise((resolve) => {
        finishFirst = resolve;
      });

      const slowRequest = async () => {
        deliveries += 1;
        releaseFirst();
        await firstBlocker;
        return { scrobbles: { scrobble: [{ ignoredMessage: { code: '0' } }] } };
      };

      const p1 = processAccount(regularUser.id, slowRequest);
      await firstStarted;
      // Second concurrent worker call must skip the leased row!
      await processAccount(regularUser.id, async () => {
        deliveries += 1;
        return { scrobbles: { scrobble: [{ ignoredMessage: { code: '0' } }] } };
      });
      finishFirst();
      await p1;

      assert.equal(deliveries, 1, 'Leased outbox row must only be delivered once across concurrent processAccount calls');
      const row = (await query('SELECT status, lease_id, lease_until FROM lastfm_outbox WHERE event_id = $1', [eventId])).rows[0];
      assert.equal(row.status, 'sent');
      assert.equal(row.lease_id, null);
      assert.equal(row.lease_until, null);
    });
  } finally {
    delete process.env.METRICS_TOKEN;
    delete process.env.LASTFM_API_KEY;
    delete process.env.LASTFM_API_SECRET;
    await app?.close();
    await pool.end();
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

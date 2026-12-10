import crypto from 'node:crypto';
import { query, transaction } from '../db.js';

// Behavior inspired by Pano Scrobbler (GPL-3.0-or-later): MainPrefs,
// PendingScrobblesWorker and FirstArtistExtractor. Independently implemented.
// https://github.com/kawaiiDango/pano-scrobbler
export const DEFAULT_SETTINGS = { enabled: true, now_playing: false, percent: 50, seconds: 240, min_duration: 30, first_artist: true };
export const hash = value => crypto.createHash('sha256').update(value).digest('hex');

let dbEncryptionSecret = null;

export function isSafeCallbackUrl(raw) {
  if (!raw || typeof raw !== 'string') return false;
  try {
    const url = new URL(raw);
    return (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) &&
      !url.username && !url.password;
  } catch {
    return false;
  }
}

export function resolveCallbackBaseUrl(req = null) {
  if (isSafeCallbackUrl(process.env.PUBLIC_URL)) {
    return process.env.PUBLIC_URL;
  }
  if (!req) return null;
  const rawHost = req.headers?.host;
  const hasRawHost = rawHost !== undefined && rawHost !== '';
  const host = typeof rawHost === 'string' && rawHost && !/[\s/@\\]/.test(rawHost)
    ? rawHost
    : null;
  const origin = req.headers?.origin;
  if (isSafeCallbackUrl(origin)) {
    const allowedOrigins = (process.env.CORS_ORIGIN || '')
      .split(',')
      .map(s => s.trim().toLowerCase())
      .filter(s => s && s !== '*');
    const originUrl = new URL(origin);
    const originNormalized = originUrl.origin.toLowerCase();
    const matchesCors = allowedOrigins.length > 0 && allowedOrigins.includes(originNormalized);
    const matchesHost = host
      ? originUrl.host.toLowerCase() === host.toLowerCase()
      : (!hasRawHost && allowedOrigins.length === 0);
    if (matchesCors || matchesHost) return origin;
  }
  if (host) {
    const proto = req.protocol === 'https' ? 'https' : 'http';
    const candidate = `${proto}://${host}`;
    if (isSafeCallbackUrl(candidate)) return candidate;
  }
  return null;
}

function activeEncryptionSecret() {
  if (process.env.LASTFM_ENCRYPTION_KEY && process.env.LASTFM_ENCRYPTION_KEY.length >= 32) {
    return process.env.LASTFM_ENCRYPTION_KEY;
  }
  if (dbEncryptionSecret && dbEncryptionSecret.length >= 32) {
    return dbEncryptionSecret;
  }
  return null;
}

export function hasEncryptionKey() {
  return Boolean(activeEncryptionSecret());
}

export async function initLastfmEncryption() {
  if (process.env.LASTFM_ENCRYPTION_KEY && process.env.LASTFM_ENCRYPTION_KEY.length >= 32) {
    return;
  }
  const generated = crypto.randomBytes(32).toString('hex');
  await query(
    `INSERT INTO app_secrets (key, value) VALUES ('lastfm_encryption_key', $1) ON CONFLICT (key) DO NOTHING`,
    [generated],
  );
  const { rows } = await query(`SELECT value FROM app_secrets WHERE key = 'lastfm_encryption_key'`);
  if (rows[0]?.value?.length >= 32) {
    dbEncryptionSecret = rows[0].value;
    if (process.env.NODE_ENV === 'production') {
      console.warn('[Security] LASTFM_ENCRYPTION_KEY is unset; Last.fm session and API secrets are encrypted with a database-stored key. Configure LASTFM_ENCRYPTION_KEY via environment variable in production.');
    }
  }
}

export function serverCredentials() {
  const apiKey = (process.env.LASTFM_API_KEY || '').trim();
  const apiSecret = (process.env.LASTFM_API_SECRET || '').trim();
  if (!apiKey || !apiSecret) return null;
  return { apiKey, apiSecret, source: 'server', hint: null };
}

export function configured() {
  return Boolean(
    serverCredentials() &&
    hasEncryptionKey() &&
    isSafeCallbackUrl(process.env.PUBLIC_URL),
  );
}

let cachedEncryptionSecret = null;
let cachedEncryptionKey = null;

function encryptionKey() {
  const secret = activeEncryptionSecret();
  if (!secret || secret.length < 32) throw new Error('Last.fm encryption key unavailable');
  if (secret !== cachedEncryptionSecret) {
    cachedEncryptionKey = crypto.scryptSync(secret, 'tunecloud-lastfm-v1', 32);
    cachedEncryptionSecret = secret;
  }
  return cachedEncryptionKey;
}

export function encryptSession(value) {
  const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map(v => v.toString('hex')).join(':');
}

export function decryptSession(value) {
  if (typeof value !== 'string') throw new Error('Invalid encrypted session');
  const parts = value.split(':');
  if (parts.length !== 3) throw new Error('Malformed encrypted session');
  const [iv, tag, data] = parts.map(v => Buffer.from(v, 'hex'));
  if (iv.length !== 12 || tag.length !== 16) throw new Error('Invalid GCM parameters');
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), iv, { authTagLength: 16 });
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

export async function resolveUserCredentials(dbClient, userId) {
  const { rows } = await dbClient.query(
    'SELECT api_key_encrypted, api_secret_encrypted, api_key_hint FROM lastfm_user_credentials WHERE user_id=$1',
    [userId],
  );
  if (rows[0]) {
    try {
      const apiKey = decryptSession(rows[0].api_key_encrypted);
      const apiSecret = decryptSession(rows[0].api_secret_encrypted);
      if (apiKey && apiSecret) {
        return { apiKey, apiSecret, source: 'user', hint: rows[0].api_key_hint };
      }
    } catch {
      return null;
    }
  }
  return serverCredentials();
}

export function signature(params, secret) {
  return crypto.createHash('md5').update(Object.keys(params).filter(k => !['format', 'callback', 'api_sig'].includes(k)).sort()
    .map(k => k + params[k]).join('') + secret, 'utf8').digest('hex');
}

export class LastfmError extends Error {
  constructor(code, retryable = false) {
    // Never forward upstream text, which may contain request secrets.
    super(({
      9: 'Reconnect your Last.fm account',
      10: 'Invalid Last.fm API key',
      13: 'Invalid Last.fm signature — check your API key and shared secret',
      29: 'Last.fm rate limit; retry scheduled',
      26: 'Last.fm suspended this API key',
    })[code] || (retryable ? 'Last.fm temporarily unavailable' : `Last.fm rejected request (${code})`));
    this.code = code; this.retryable = retryable;
  }
}

export async function lastfmRequest(method, values = {}, session, fetcher = globalThis.fetch, credentials = null) {
  const apiKey = credentials?.apiKey || process.env.LASTFM_API_KEY;
  const apiSecret = credentials?.apiSecret || process.env.LASTFM_API_SECRET;
  const params = { ...values, method, api_key: apiKey, ...(session ? { sk: session } : {}) };
  params.api_sig = signature(params, apiSecret);
  params.format = 'json';
  try {
    const response = await fetcher('https://ws.audioscrobbler.com/2.0/', {
      method: 'POST', body: new URLSearchParams(params), signal: AbortSignal.timeout(10000),
    });
    if (response.status === 429 || response.status >= 500) throw new LastfmError(response.status, true);
    const data = await response.json();
    if (data.error) throw new LastfmError(Number(data.error), [8, 11, 16, 29].includes(Number(data.error)));
    if (!response.ok) throw new LastfmError(response.status);
    return data;
  } catch (error) {
    if (error instanceof LastfmError) throw error;
    throw new LastfmError('network', true);
  }
}

export function threshold(duration, settings = DEFAULT_SETTINGS) {
  return Math.min(duration * settings.percent / 100, settings.seconds);
}

export function eligible(duration, listened, settings = DEFAULT_SETTINGS) {
  return Number.isFinite(duration) && duration > settings.min_duration && Number.isFinite(listened) && listened >= threshold(duration, settings);
}

export function metadataPayload(track, settings, overrides = {}) {
  const allArtists = track.metadata?.artists?.length > 1 ? track.metadata.artists.map(a => a.name).filter(Boolean).join(', ') : '';
  const value = {
    artist: (settings.first_artist ? track.metadata?.artists?.[0]?.name || track.artist : null) ||
      (allArtists && (!track.track_artist_credit || track.track_artist_credit === track.artist) ? allArtists : track.track_artist_credit) || track.artist || '',
    track: track.title || '', album: track.album || '',
    albumArtist: (settings.first_artist ? track.metadata?.albumArtists?.[0]?.name || track.album_artist : null) || track.album_artist_credit || track.album_artist || '',
    duration: String(Math.floor(track.duration || 0)),
  };
  for (const key of ['artist', 'track', 'album', 'albumArtist']) if (overrides[key] !== undefined) value[key] = overrides[key];
  for (const key of ['artist', 'track', 'album', 'albumArtist']) value[key] = value[key].trim();
  return value;
}

export async function trackMetadata(client, trackId, userId, settings) {
  const { rows } = await client.query(`SELECT t.*, a.name AS artist, al.title AS album, aa.name AS album_artist,
    COALESCE(r.overrides,'{}') AS overrides, COALESCE(r.blocked,false) AS track_blocked,
    EXISTS (SELECT 1 FROM lastfm_artist_blocks b WHERE b.user_id=$2 AND
      (b.artist_id=t.artist_id OR EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(t.metadata->'artists','[]')) c WHERE c->>'id'=b.artist_id::text))) AS artist_blocked
    FROM tracks t LEFT JOIN artists a ON a.id=t.artist_id LEFT JOIN albums al ON al.id=t.album_id
    LEFT JOIN artists aa ON aa.id=al.artist_id LEFT JOIN lastfm_track_rules r ON r.track_id=t.id AND r.user_id=$2 WHERE t.id=$1`, [trackId, userId]);
  const track = rows[0];
  if (!track) return null;
  return { track, payload: metadataPayload(track, settings, track.overrides), blocked: track.track_blocked || track.artist_blocked };
}

export function batchParams(entries) {
  return Object.fromEntries(entries.flatMap((entry, i) => Object.entries(entry.payload).filter(([, v]) => v !== '').map(([k, v]) => [`${k}[${i}]`, v])));
}

export async function processAccount(userId, request = lastfmRequest) {
  // Phase 1: Claim a due batch in a short transaction with a unique 60s lease
  // so no DB pool connection or FOR UPDATE row lock is held during external Last.fm HTTP I/O
  // and concurrent retry/reconnect cannot cause duplicate deliveries or clobber fresh sessions.
  const claimed = await transaction(async client => {
    const account = (await client.query(`SELECT * FROM lastfm_accounts WHERE user_id=$1 AND enabled AND NOT needs_reauth FOR UPDATE SKIP LOCKED`, [userId])).rows[0];
    if (!account) return null;
    const entries = (await client.query(`SELECT * FROM lastfm_outbox
      WHERE user_id=$1 AND connection_id=$2 AND status='pending'
        AND next_attempt_at<=now()
        AND (lease_until IS NULL OR lease_until <= now())
      ORDER BY (payload->>'timestamp')::bigint,id LIMIT 50 FOR UPDATE SKIP LOCKED`, [userId, account.connection_id])).rows;
    if (!entries.length) return null;
    const creds = await resolveUserCredentials(client, userId);
    if (!creds) {
      await client.query('UPDATE lastfm_accounts SET needs_reauth=true WHERE user_id=$1 AND connection_id=$2 AND session_secret=$3', [userId, account.connection_id, account.session_secret]);
      return null;
    }
    let session;
    try { session = decryptSession(account.session_secret); }
    catch {
      await client.query('UPDATE lastfm_accounts SET needs_reauth=true WHERE user_id=$1 AND connection_id=$2 AND session_secret=$3', [userId, account.connection_id, account.session_secret]);
      return null;
    }
    const leaseId = crypto.randomUUID();
    await client.query(
      `UPDATE lastfm_outbox
       SET lease_id=$2, lease_until=now()+interval '60 seconds', next_attempt_at=now()+interval '60 seconds', updated_at=now()
       WHERE id=ANY($1::bigint[])`,
      [entries.map(e => e.id), leaseId]
    );
    return { account, entries, creds, session, leaseId };
  });

  if (!claimed) return;
  const { account, entries, creds, session, leaseId } = claimed;

  // Phase 2: Perform upstream Last.fm HTTP call outside any DB transaction.
  let result = null;
  let deliveryError = null;
  try {
    result = request === lastfmRequest
      ? await lastfmRequest('track.scrobble', batchParams(entries), session, globalThis.fetch, creds)
      : await request('track.scrobble', batchParams(entries), session, creds);
    const raw = result?.scrobbles?.scrobble;
    const items = Array.isArray(raw) ? raw : raw ? [raw] : [];
    if (items.length !== entries.length || items.some(item => !/^\d+$/.test(String(item.ignoredMessage?.code ?? '')))) {
      throw new LastfmError('invalid-response', true);
    }
    result = items;
  } catch (error) {
    if (!(error instanceof LastfmError)) {
      await query(
        `UPDATE lastfm_outbox
         SET lease_id=NULL, lease_until=NULL, next_attempt_at=now(), updated_at=now()
         WHERE id=ANY($1::bigint[]) AND status='pending' AND lease_id=$2`,
        [entries.map(e => e.id), leaseId]
      ).catch(() => {});
      throw error;
    }
    deliveryError = error;
  }

  // Phase 3: Persist delivery outcome in a short transaction, guarded by lease_id and session_secret.
  return transaction(async client => {
    if (!deliveryError) {
      for (const [i, entry] of entries.entries()) {
        const code = String(result[i].ignoredMessage?.code ?? '');
        const retry = code === '5'; // Daily scrobble limit, not a permanent rejection.
        await client.query(`UPDATE lastfm_outbox
          SET status=$2, attempts=attempts+1, last_error=$3,
              lease_id=NULL, lease_until=NULL,
              next_attempt_at=now()+interval '24 hours', updated_at=now()
          WHERE id=$1 AND status='pending' AND lease_id=$4`,
        [entry.id, retry ? 'pending' : code === '0' ? 'sent' : 'ignored', code === '0' ? null : `Last.fm ignored scrobble (code ${code})`, leaseId]);
      }
      return;
    }
    const authOrKeyError = [4, 9, 10, 13, 26].includes(deliveryError.code);
    if (authOrKeyError) {
      await client.query(
        'UPDATE lastfm_accounts SET needs_reauth=true WHERE user_id=$1 AND connection_id=$2 AND session_secret=$3',
        [userId, account.connection_id, account.session_secret]
      );
    }
    await client.query(`UPDATE lastfm_outbox
      SET status=$2, attempts=attempts+1, last_error=$3,
          lease_id=NULL, lease_until=NULL,
          next_attempt_at=now()+CASE WHEN $4::int IS NOT NULL THEN $4 ELSE LEAST(3600,10*(1<<LEAST(attempts,9))) END*interval '1 second',
          updated_at=now()
      WHERE id=ANY($1::bigint[]) AND status='pending' AND lease_id=$5`,
    [entries.map(e => e.id), deliveryError.retryable || deliveryError.code === 9 ? 'pending' : 'failed', deliveryError.message, deliveryError.code === 29 ? 300 : null, leaseId]);
  });
}

export function startWorker(logger) {
  let stopped = false, running = null;
  const tick = () => {
    if (stopped || running || !hasEncryptionKey()) return;
    running = (async () => {
      const { rows } = await query(`SELECT DISTINCT a.user_id FROM lastfm_accounts a JOIN lastfm_outbox o ON o.user_id=a.user_id
        WHERE a.enabled AND NOT a.needs_reauth AND o.status='pending' AND o.next_attempt_at<=now()
          AND (o.lease_until IS NULL OR o.lease_until <= now()) LIMIT 100`);
      for (const row of rows) {
        if (stopped) break;
        try { await processAccount(row.user_id); } catch { logger.error('Last.fm account delivery failed; will retry'); }
      }
      await query('DELETE FROM lastfm_auth_attempts WHERE expires_at<now()');
    })().catch(() => logger.error('Last.fm worker failed; will retry')).finally(() => { running = null; });
  };
  const timer = setInterval(tick, 10000); timer.unref(); tick();
  return async () => { stopped = true; clearInterval(timer); await running; };
}

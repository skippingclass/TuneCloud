-- Migration: 023_lastfm_user_keys
-- Stores optional per-user encrypted Last.fm API key & shared secret (BYOK)
-- so users with their own Last.fm API key can scrobble without server-wide .env keys.

CREATE TABLE IF NOT EXISTS lastfm_user_credentials (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  api_key_encrypted TEXT NOT NULL,
  api_secret_encrypted TEXT NOT NULL,
  api_key_hint TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

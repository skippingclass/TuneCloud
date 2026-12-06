-- Migration: 025_user_track_lyrics
-- Per-user manual lyrics overrides and timing offsets so users cannot overwrite
-- each other's lyrics or timing globally, and offset updates never reset cache TTL.

CREATE TABLE IF NOT EXISTS user_track_lyrics (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  synced BOOLEAN,
  type VARCHAR(20),
  lyrics TEXT,
  enhanced_lyrics TEXT,
  source VARCHAR(30),
  provider_meta JSONB,
  offset_ms INTEGER NOT NULL DEFAULT 0,
  manual_override BOOLEAN NOT NULL DEFAULT FALSE,
  fetched_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, track_id)
);

CREATE INDEX IF NOT EXISTS idx_user_track_lyrics_track_id ON user_track_lyrics (track_id);

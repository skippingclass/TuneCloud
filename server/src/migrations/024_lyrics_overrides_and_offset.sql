-- Migration: 024_lyrics_overrides_and_offset
-- Support per-track timing offset (ms) and pinned manual match / imported lyrics overrides.

ALTER TABLE track_lyrics
  ADD COLUMN IF NOT EXISTS offset_ms INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS manual_override BOOLEAN NOT NULL DEFAULT FALSE;

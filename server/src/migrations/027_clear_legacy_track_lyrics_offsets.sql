-- Migration: 027_clear_legacy_track_lyrics_offsets
-- Clear legacy shared track_lyrics.offset_ms values now that timing offsets live
-- exclusively per-user in user_track_lyrics (migration 025).

UPDATE track_lyrics
SET offset_ms = 0
WHERE offset_ms IS DISTINCT FROM 0;

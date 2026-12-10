-- Migration: 026_lastfm_lease_and_lyrics_cleanup
-- 1. Add explicit lease columns to lastfm_outbox so in-flight worker deliveries cannot be
--    re-claimed or overwritten by concurrent /api/lastfm/retry or reconnect operations.
-- 2. Clear legacy manual_override flags on shared track_lyrics now that per-user overrides
--    live exclusively in user_track_lyrics (migration 025).

ALTER TABLE lastfm_outbox
  ADD COLUMN IF NOT EXISTS lease_id UUID,
  ADD COLUMN IF NOT EXISTS lease_until TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS lastfm_outbox_pending_lease
  ON lastfm_outbox (next_attempt_at, lease_until)
  WHERE status = 'pending';

UPDATE track_lyrics
SET manual_override = FALSE
WHERE manual_override = TRUE;

-- Migration: 020_spicy_lyrics_metadata
-- Store provider-specific structured lyrics metadata (attribution, syllable timings, duet/background cues)
-- while keeping track_lyrics.lyrics clean LRC/plain for OpenSubsonic compatibility.

ALTER TABLE track_lyrics
  ADD COLUMN IF NOT EXISTS provider_meta JSONB;

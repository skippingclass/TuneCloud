-- Migration: 021_lyrics_preferences
-- Per-user ordered lyrics source priority and enable/disable toggles.

CREATE TABLE IF NOT EXISTS user_lyrics_settings (
  user_id INT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  sources JSONB NOT NULL,
  updated_at TIMESTAMP WITHOUT TIME ZONE DEFAULT NOW()
);

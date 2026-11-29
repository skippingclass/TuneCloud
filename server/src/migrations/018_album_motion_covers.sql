CREATE TABLE IF NOT EXISTS album_motion_covers (
  album_id INTEGER PRIMARY KEY REFERENCES albums(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'miss',
  apple_album_id TEXT,
  square_m3u8 TEXT,
  tall_m3u8 TEXT,
  square_file TEXT,
  tall_file TEXT,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_album_motion_covers_checked_at
  ON album_motion_covers(checked_at);

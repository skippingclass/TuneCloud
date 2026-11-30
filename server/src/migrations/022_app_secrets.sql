-- Migration: 022_app_secrets
-- Persists auto-generated installation secrets (e.g. JWT_SECRET) when not explicitly configured via env.

CREATE TABLE IF NOT EXISTS app_secrets (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT NOW()
);

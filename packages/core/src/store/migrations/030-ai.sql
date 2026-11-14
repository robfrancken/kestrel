-- WP 5.16 plan §3.1.1: AI, held by the core, never in settings or on a connection, so no import, duplicate, URL or
-- sync can turn it on. ai_state is one row: the switch, off by default, and the default provider, which goes with its
-- provider. ai_secrets holds each provider's key as main's ciphertext only, and goes with its provider. ai_access has
-- a row only while the connection is opted in, and goes with it. confirmed_protected: the opt-in was typed while the
-- connection was protected.
CREATE TABLE ai_providers (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('anthropic', 'openaiCompatible')),
  name TEXT NOT NULL,
  base_url TEXT NOT NULL,
  model TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE ai_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  default_provider_id TEXT REFERENCES ai_providers (id) ON DELETE SET NULL
) STRICT;

INSERT INTO ai_state (id) VALUES (1);

CREATE TABLE ai_secrets (
  provider_id TEXT PRIMARY KEY REFERENCES ai_providers (id) ON DELETE CASCADE,
  ciphertext TEXT NOT NULL,
  backend TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE ai_access (
  connection_id TEXT PRIMARY KEY REFERENCES connections (id) ON DELETE CASCADE,
  confirmed_protected INTEGER NOT NULL CHECK (confirmed_protected IN (0, 1)),
  updated_at TEXT NOT NULL
) STRICT;

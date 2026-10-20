-- Review design §3.3 (decision RV2): code-host sign-ins, one per kind and host, shared by every applet. The tokens
-- live in account_secrets as ciphertext only, encrypted through main (spec 01 §4.7); memory-only sign-ins are never
-- written. `state` is 'expired' once a refresh failed or the host refused the token, so the UI asks to sign in again.
CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  host TEXT NOT NULL,
  login TEXT NOT NULL,
  name TEXT,
  auth TEXT NOT NULL CHECK (auth IN ('app', 'token')),
  client_id TEXT,
  access_expires_at TEXT,
  refresh_expires_at TEXT,
  state TEXT NOT NULL DEFAULT 'ok' CHECK (state IN ('ok', 'expired')),
  created_at TEXT NOT NULL,
  UNIQUE (kind, host)
) STRICT;

CREATE TABLE account_secrets (
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  key TEXT NOT NULL CHECK (key IN ('accessToken', 'refreshToken')),
  ciphertext TEXT NOT NULL,
  backend TEXT NOT NULL,
  PRIMARY KEY (account_id, key)
) STRICT;

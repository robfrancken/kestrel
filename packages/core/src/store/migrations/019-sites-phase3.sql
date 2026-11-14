-- Sites Phase 3 plan (WP 13.15 to 13.22): every table Phase 3 needs, in this one migration; later Phase 3 PRs add none.

-- §3.2.3: the one local CA. The root's private key is never stored (it is gone once it signed the intermediate); the
-- intermediate's key is stored only as ciphertext, with the backend that sealed it. Deleting the row (Undo of the
-- trust) destroys the CA.
CREATE TABLE sites_ca (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  root_pem TEXT NOT NULL,
  intermediate_pem TEXT NOT NULL,
  key_ciphertext TEXT NOT NULL,
  key_backend TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;

-- §3.2.5: each applied system change, so Undo removes exactly what {brand} wrote. `steps` (JSON) are the applied steps
-- with the SHA-256 of each file written; `details` (JSON) the names, fingerprint, serial, NSS databases or previous
-- sysctl value.
CREATE TABLE sites_system_changes (
  kind TEXT PRIMARY KEY CHECK (kind IN ('testNames', 'caTrust', 'lowPorts')),
  mechanism TEXT NOT NULL,
  steps TEXT NOT NULL,
  details TEXT NOT NULL,
  applied_at TEXT NOT NULL
) STRICT;

-- §3.3: native service instances, one per kind and line. pid, started_at and program are set while one runs, so the
-- next core re-adopts it by identity, or drops the row and kills nothing.
CREATE TABLE native_services (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  line TEXT NOT NULL,
  version TEXT NOT NULL,
  port INTEGER NOT NULL,
  ui_port INTEGER,
  pid INTEGER,
  started_at TEXT,
  program TEXT,
  stop_requested INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
) STRICT;

-- §3.4: the shares running now (a tunnel's pid, started_at and program; none for LAN). At core start every row is
-- stopped: a share never resumes.
CREATE TABLE site_shares (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  pid INTEGER,
  started_at TEXT,
  program TEXT,
  expires_at TEXT NOT NULL
) STRICT;

-- §3.4: one tunnel token per provider (it belongs to an account, not a site), only as ciphertext.
CREATE TABLE tunnel_secrets (
  provider TEXT PRIMARY KEY CHECK (provider IN ('cloudflare', 'ngrok', 'expose')),
  ciphertext TEXT NOT NULL,
  backend TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

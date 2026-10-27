-- Deploy Phase 4 plan §3.3 (DEPLOY-40): each Server's last read-only security audit, one row per Server, replaced by
-- the next and gone with its Server. audit_json is the ServerAudit as the contract shapes it: findings with their short
-- subjects, the listening ports, the admin groups' member names and counts, never the Server's output.
CREATE TABLE server_audits (
  server_id TEXT PRIMARY KEY REFERENCES servers (id) ON DELETE CASCADE,
  audited_at TEXT NOT NULL,
  audit_json TEXT NOT NULL
) STRICT;

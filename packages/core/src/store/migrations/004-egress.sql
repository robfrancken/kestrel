-- Suite principles §3.4: the Network ledger. One row per host, port, protocol, applet and source (what configured
-- the connection); host and port only, never a URL, path or credential. source_id is '' for { kind: 'update' }
-- and the job id for { kind: 'download' }.
CREATE TABLE egress_ledger (
  host TEXT NOT NULL,
  port INTEGER NOT NULL,
  protocol TEXT NOT NULL,
  applet TEXT NOT NULL,
  source_kind TEXT NOT NULL,
  source_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  first_seen TEXT NOT NULL,
  last_used TEXT NOT NULL,
  count INTEGER NOT NULL,
  blocked INTEGER NOT NULL,
  PRIMARY KEY (host, port, protocol, applet, source_kind, source_id)
) STRICT;

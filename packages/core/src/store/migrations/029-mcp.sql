-- WP 5.18 plan §3.1.3–§3.1.4: the MCP bridge, held by the core, never in settings or on a connection, so no import,
-- duplicate, URL or sync can turn it on. mcp_state is one row: the bridge's switch and the sources an agent may read
-- besides connections, each off by default. mcp_access has a row only while agents may read the connection, and goes
-- with it. confirmed_protected: read was turned on with the connection's name typed while it was protected.
CREATE TABLE mcp_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  findings INTEGER NOT NULL DEFAULT 0 CHECK (findings IN (0, 1)),
  requests INTEGER NOT NULL DEFAULT 0 CHECK (requests IN (0, 1)),
  deploys INTEGER NOT NULL DEFAULT 0 CHECK (deploys IN (0, 1))
) STRICT;

INSERT INTO mcp_state (id) VALUES (1);

CREATE TABLE mcp_access (
  connection_id TEXT PRIMARY KEY REFERENCES connections (id) ON DELETE CASCADE,
  writes INTEGER NOT NULL CHECK (writes IN (0, 1)),
  confirmed_protected INTEGER NOT NULL CHECK (confirmed_protected IN (0, 1)),
  updated_at TEXT NOT NULL
) STRICT;

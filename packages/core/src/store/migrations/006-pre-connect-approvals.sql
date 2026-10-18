-- Database 1.x amendment 2: the pre-connect commands the user approved in main's native dialog. One row per
-- approved invocation: its hash only (runtime/pre-connect/command.ts invocationHash), never the command, its
-- arguments or its environment. Only the core writes it, after the dialog's Run; no RPC method does.
CREATE TABLE pre_connect_approvals (hash TEXT PRIMARY KEY, approved_at TEXT NOT NULL) STRICT;

// The limits protocol 1.0 leaves to the host (WP 5.1 §3.2.5; 02 §5.au "Limits held by later PRs"): call timeouts,
// cuts to the text a driver sends, and caps on the SQL it builds. The framing, column and nesting limits are the
// protocol's own (`@suite/driver-api/protocol`).

/** Each `dialect.*` builder call. */
export const BUILDER_TIMEOUT_MS = 10_000;
/** A call with no signal: introspection, admin reads, currentDatabase, currentSchema, useDatabase, setSchema. */
export const UNSIGNALLED_TIMEOUT_MS = 120_000;
/** `session.open` waits `connectTimeoutMs` and this much more. */
export const OPEN_GRACE_MS = 5_000;
/** `session.close`. */
export const CLOSE_TIMEOUT_MS = 5_000;
/** The answer to `session.cancel`, and the cancelled execution's end after it. */
export const CANCEL_TIMEOUT_MS = 5_000;

/** An error's message, in UTF-8 bytes. */
export const ERROR_MESSAGE_MAX_BYTES = 4 * 1024;
/** An error's detail and hint, each. */
export const ERROR_DETAIL_MAX_BYTES = 16 * 1024;
/** One notice. */
export const NOTICE_MAX_BYTES = 4 * 1024;
/** Notices per execution; the rest are counted in one last notice. */
export const NOTICES_MAX = 1000;
/** One introspection statement's SQL. */
export const STATEMENT_SQL_MAX_BYTES = 64 * 1024;
/** Introspection statements per call; the rest are dropped. */
export const STATEMENTS_PER_CALL_MAX = 1000;
/** `structure` warnings kept, each cut as a notice is. */
export const STRUCTURE_WARNINGS_MAX = 100;
/** Calls that gave up (a timeout, an abort) still awaiting their late answer; the oldest are let go past it. */
export const LATE_CALLS_MAX = 256;
/** Sessions this driver closed lately, whose `session.lost` is dropped rather than a violation. */
export const CLOSED_SESSIONS_KEPT = 256;
/** A protocol violation's excerpt in the log. */
export const VIOLATION_MAX_CHARS = 512;
/** The driver's name and version from `initialize`, each. */
export const DRIVER_LABEL_MAX_CHARS = 64;

/** One statement a builder returns. */
export const BUILT_STATEMENT_MAX_BYTES = 1024 * 1024;
/** `structure`'s statements. `rowChanges` may return at most 4 per change, and 2 more. */
export const STRUCTURE_STATEMENTS_MAX = 1000;

/** Sockets a session's driver may have open through its relay at once; one more is closed. */
export const RELAY_SOCKETS_MAX = 8;

/** How long a closed session's secrets stay redacted: a late stderr line or error may still echo them. */
export const SECRET_LINGER_MS = 60_000;

// Protocol 1.0's limits (WP 5.1 §3.2.5). Both ends enforce them; a peer that breaks one is a protocol violation.

/** The longest line, in bytes, without its newline. */
export const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;
/** Bytes the host lets wait in the driver's stdin before it treats the driver as no longer reading. */
export const MAX_PENDING_WRITE_BYTES = 32 * 1024 * 1024;
/** The batches a driver may send for an execution before the host's first `rows.credit`. */
export const INITIAL_CREDIT = 2;
/** The most columns one result may have. */
export const MAX_COLUMNS = 4096;
/** How deep `array` cells may nest. */
export const MAX_ARRAY_DEPTH = 8;

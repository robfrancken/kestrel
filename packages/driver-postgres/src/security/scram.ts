import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';

// The SCRAM-SHA-256 verifier Postgres stores for a password (WP 5.11 plan §2.6, Q5), computed here so `PASSWORD '…'`
// carries the verifier, never the password: a utility statement takes no bind parameters, so a password in its text
// would reach pg_stat_activity, statement logs, pg_stat_statements and, by default, the server log of a failing
// statement. psql's \password sends a verifier the same way. RFC 5802 and RFC 7677; Postgres's own format is
// `SCRAM-SHA-256$<iterations>:<salt>$<StoredKey>:<ServerKey>`, each part base64.

/** Postgres's default `scram_iterations`. */
export const SCRAM_ITERATIONS = 4096;
const SALT_BYTES = 16;

export const scramSalt = (): Buffer => randomBytes(SALT_BYTES);

/**
 * Whether the driver sends `password` as a verifier. Postgres SASLpreps a password before hashing it, but leaves an
 * all-ASCII one as it is (pg_saslprep), so for any ASCII password a verifier computed here matches (review of #227).
 * Any other password (and an empty one, which Postgres treats as no password) goes to the server as text for it to
 * hash.
 */
export const sendsVerifier = (password: string): boolean =>
  password.length > 0 &&
  Array.from(password, (char) => char.charCodeAt(0)).every((code) => code > 0 && code < 0x80);

export function scramVerifier(password: string, salt: Buffer, iterations = SCRAM_ITERATIONS): string {
  const salted = pbkdf2Sync(password, salt, iterations, 32, 'sha256');
  const clientKey = createHmac('sha256', salted).update('Client Key').digest();
  const storedKey = createHash('sha256').update(clientKey).digest();
  const serverKey = createHmac('sha256', salted).update('Server Key').digest();
  const b64 = (bytes: Buffer): string => bytes.toString('base64');
  return `SCRAM-SHA-256$${iterations}:${b64(salt)}$${b64(storedKey)}:${b64(serverKey)}`;
}

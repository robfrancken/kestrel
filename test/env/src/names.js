/** Postgres identifiers are limited to 63 bytes; MySQL allows 64. */
const MAX_NAME_LENGTH = 63;
const DAY_MS = 24 * 60 * 60 * 1000;
const NAME_PATTERN = /^suite_(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})[a-z0-9]{4}_[a-z0-9_]+$/;
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** @param {Date} date @returns {string} yyMMddHHmm in UTC */
function timestamp(date) {
  const two = (/** @type {number} */ value) => String(value).padStart(2, '0');
  return (
    two(date.getUTCFullYear() % 100) +
    two(date.getUTCMonth() + 1) +
    two(date.getUTCDate()) +
    two(date.getUTCHours()) +
    two(date.getUTCMinutes())
  );
}

/** @returns {string} four random lowercase letters or digits */
function randomSuffix() {
  let suffix = '';
  for (let index = 0; index < 4; index += 1) suffix += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  return suffix;
}

/**
 * Name for a per-run test database: suite_<yyMMddHHmm><4 random>_<suite> (spec 04-quality.md §2.4).
 * @param {string} suite short description of the test suite, e.g. "conformance"
 * @param {{ now?: Date, random?: () => string }} [options]
 * @returns {string}
 */
export function testDatabaseName(suite, { now = new Date(), random = randomSuffix } = {}) {
  const cleanSuite = suite
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (cleanSuite === '') throw new Error(`invalid test suite name: ${JSON.stringify(suite)}`);
  const suffix = random();
  if (!/^[a-z0-9]{4}$/.test(suffix))
    throw new Error(`random suffix must be 4 lowercase letters or digits, got ${suffix}`);
  return `suite_${timestamp(now)}${suffix}_${cleanSuite}`.slice(0, MAX_NAME_LENGTH);
}

/**
 * Creation time of a test database, or null when `name` is not a well-formed test database name.
 * @param {string} name
 * @returns {{ createdAt: Date } | null}
 */
export function parseTestDatabaseName(name) {
  const match = NAME_PATTERN.exec(name);
  if (!match) return null;
  const [year = 0, month = 0, day = 0, hour = 0, minute = 0] = match.slice(1, 6).map(Number);
  const createdAt = new Date(Date.UTC(2000 + year, month - 1, day, hour, minute));
  const roundTrips =
    createdAt.getUTCMonth() === month - 1 &&
    createdAt.getUTCDate() === day &&
    createdAt.getUTCHours() === hour &&
    createdAt.getUTCMinutes() === minute;
  return roundTrips ? { createdAt } : null;
}

/**
 * True only for well-formed test database names older than `maxAgeMs` (default 24 hours).
 * User databases, malformed names and future timestamps are never expired.
 * @param {string} name
 * @param {Date} now
 * @param {number} [maxAgeMs]
 */
export function isExpiredTestDatabase(name, now, maxAgeMs = DAY_MS) {
  const parsed = parseTestDatabaseName(name);
  return parsed !== null && now.getTime() - parsed.createdAt.getTime() > maxAgeMs;
}

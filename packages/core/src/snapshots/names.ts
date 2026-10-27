import { createHash } from 'node:crypto';

import { cutUtf8 } from '#core/util/utf8';

// {brand}'s own names for what a snapshot leaves on a database server (capture and snapshot design §11, §12): a
// Postgres template copy is `<db>__snap_<12 hex of the snapshot's id>`, cut to 63 bytes with a hash of the database's
// name when it is long, as the sites applet's branch names are. Nothing is ever dropped unless its name ends in the
// pattern for the snapshot whose record names it: the check runs again just before each DROP DATABASE.

/** Postgres' longest identifier; MySQL's is 64. */
const NAME_MAX_BYTES = 63;
const OWN = /__snap_([0-9a-f]{12})$/;

/** The last 12 hex digits of a snapshot's id: a UUIDv7's random part. */
export const shortId = (snapshotId: string): string => snapshotId.replaceAll('-', '').slice(-12);

/** `base` with `suffix`, cut to 63 bytes with a hash of `base` when long. */
function withSuffix(base: string, suffix: string): string {
  const name = `${base}${suffix}`;
  if (Buffer.byteLength(name) <= NAME_MAX_BYTES) return name;
  const hash = createHash('sha256').update(base).digest('hex').slice(0, 6);
  return `${cutUtf8(base, NAME_MAX_BYTES - Buffer.byteLength(suffix) - hash.length - 1)}_${hash}${suffix}`;
}

export const snapshotDatabaseName = (database: string, snapshotId: string): string =>
  withSuffix(database, `__snap_${shortId(snapshotId)}`);

/** Where a Postgres restore builds its copy before it drops the target (review of #364). */
export const restoreDatabaseName = (database: string, planId: string): string =>
  withSuffix(database, `__restore_${shortId(planId)}`);

/** {brand}'s own databases: a snapshot's copy, a restore's copy, a masked clone's staging. Never a restore's target. */
export const isReservedDatabase = (name: string): boolean =>
  /__(?:snap|restore)_[0-9a-f]{12}$/.test(name) || name.includes('__masking_');

/** Whether `name` is the server database {brand} made for this snapshot, by its own pattern only. */
export function isOwnSnapshotDatabase(name: string, snapshotId: string): boolean {
  const found = OWN.exec(name);
  return found !== null && found[1] === shortId(snapshotId) && Buffer.byteLength(name) <= NAME_MAX_BYTES;
}

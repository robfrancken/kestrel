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

export function snapshotDatabaseName(database: string, snapshotId: string): string {
  const suffix = `__snap_${shortId(snapshotId)}`;
  const name = `${database}${suffix}`;
  if (Buffer.byteLength(name) <= NAME_MAX_BYTES) return name;
  const hash = createHash('sha256').update(database).digest('hex').slice(0, 6);
  return `${cutUtf8(database, NAME_MAX_BYTES - Buffer.byteLength(suffix) - hash.length - 1)}_${hash}${suffix}`;
}

/** Whether `name` is the server database {brand} made for this snapshot, by its own pattern only. */
export function isOwnSnapshotDatabase(name: string, snapshotId: string): boolean {
  const found = OWN.exec(name);
  return found !== null && found[1] === shortId(snapshotId) && Buffer.byteLength(name) <= NAME_MAX_BYTES;
}

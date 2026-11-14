import { z } from 'zod';

import {
  ConnectionDraftSchema,
  EnvironmentTagSchema,
  type ConnectionDraft,
  type EnvironmentTag,
} from './connections';
import { EnvironmentKeySchema } from './projects';

// Sites ROADMAP, B7 (2.72.0; WP 13.23): a {applet.database} connection made from a site's `.env`. The core reads the
// file in the site's folder (Laravel's `DB_*` keys, else `DATABASE_URL`) and fills the connection form; nothing is
// saved until the user presses Save. The password never leaves the core: the form gets `passwordFrom`, and on Save or
// Test the core reads `.env` again, checks the password against the keyed hash it took when filling the form, and
// uses it (stored in the keychain on Save). A `${VAR}` reference isn't expanded: its field is left blank, with a note.

/** The `.env` fields a fill can leave blank, each with a note. */
export const ENV_CONNECTION_FIELDS = ['host', 'port', 'database', 'user', 'password', 'file'] as const;
export type EnvConnectionField = (typeof ENV_CONNECTION_FIELDS)[number];

/** Why a field was left blank: it uses a `${VAR}` reference, or its value doesn't fit the field. */
export const ENV_CONNECTION_NOTES = ['reference', 'invalid'] as const;
export type EnvConnectionNote = (typeof ENV_CONNECTION_NOTES)[number];

/**
 * `data.reason` of an INVALID_INPUT refusal:
 * - `envMissing`: the site's folder has no `.env`, or it can't be read safely (a link out of the folder, too large);
 * - `envNoDatabase`: it names no database (no `DB_CONNECTION`, and no `DATABASE_URL`);
 * - `envUnsupported`: its driver isn't mysql, mariadb, pgsql or sqlite;
 * - `envOutsideFolder`: an sqlite path that doesn't resolve inside the site's folder;
 * - `envChanged`: on Save or Test, the password in `.env` no longer matches the one the form was filled from (fill
 *   the form again).
 */
export const ENV_CONNECTION_REASONS = [
  'envMissing',
  'envNoDatabase',
  'envUnsupported',
  'envOutsideFolder',
  'envChanged',
] as const;
export type EnvConnectionReason = (typeof ENV_CONNECTION_REASONS)[number];

/**
 * Where a filled form's password is: in the site's `.env`, as the core read it then. `check` is opaque: a keyed hash
 * the core alone can make, never the password or a plain hash of it.
 */
export interface EnvPasswordSource {
  kind: 'env';
  siteId: string;
  check: string;
}

export const EnvPasswordSourceSchema = z.strictObject({
  kind: z.literal('env'),
  siteId: z.string().min(1).max(64),
  check: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});

/**
 * The connection form, filled from a site's `.env`: the draft (no secret in it), where its password is (null when
 * `.env` has none to use), the keys it came from, the fields left blank and why, and the Project environment the new
 * connection is linked to once saved (the site's), with that environment's tag already in the draft.
 */
export interface ConnectionFromEnv {
  draft: ConnectionDraft;
  passwordFrom: EnvPasswordSource | null;
  from: 'laravel' | 'databaseUrl';
  notes: { field: EnvConnectionField; note: EnvConnectionNote }[];
  /** Null for a site in no Project: the connection belongs to none. */
  link: { projectId: string; environmentKey: string; tag: EnvironmentTag } | null;
}

export const ConnectionFromEnvSchema = z.strictObject({
  draft: ConnectionDraftSchema.refine((draft) => draft.secrets === undefined, 'No secret in a filled form'),
  passwordFrom: EnvPasswordSourceSchema.nullable(),
  from: z.enum(['laravel', 'databaseUrl']),
  notes: z
    .array(z.strictObject({ field: z.enum(ENV_CONNECTION_FIELDS), note: z.enum(ENV_CONNECTION_NOTES) }))
    .max(ENV_CONNECTION_FIELDS.length),
  link: z
    .strictObject({
      projectId: z.string().min(1),
      environmentKey: EnvironmentKeySchema,
      tag: EnvironmentTagSchema,
    })
    .nullable(),
});

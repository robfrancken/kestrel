import { z } from 'zod';

import { ConnectionDraftSchema, EnvironmentTagSchema, type ConnectionDraft } from './connections';
import { McpAgentNameSchema, McpInstantSchema } from './mcp';
import { EnvironmentKeySchema } from './projects';

// Sites ROADMAP, B7 (2.72.0; WP 13.23): a {applet.database} connection made from a site's `.env`. The core reads the
// file in the site's folder (Laravel's `DB_*` keys, else `DATABASE_URL`) and fills the connection form; nothing is
// saved until the user presses Save. The password never leaves the core: the form gets `passwordFrom`, and on Save or
// Test the core reads `.env` again, checks the password against the keyed hash it took when filling the form, and
// uses it (stored in the keychain on Save). A `${VAR}` reference isn't expanded: its field is left blank, with a note.
//
// 2.84.0: the same form filled from a Project's root `.env` (`connections.fromEnv { projectId }`), and a connection an
// agent proposes over MCP (`bridge.proposeConnection`). The core keeps a proposal in memory, its password with it; a
// window lists it with no secret, and nothing is saved until the user reviews the filled form and presses Save.

/** The `.env` fields a fill can leave blank, each with a note. */
export const ENV_CONNECTION_FIELDS = ['host', 'port', 'database', 'user', 'password', 'file'] as const;
export type EnvConnectionField = (typeof ENV_CONNECTION_FIELDS)[number];

/** Why a field was left blank: it uses a `${VAR}` reference, or its value doesn't fit the field. */
export const ENV_CONNECTION_NOTES = ['reference', 'invalid'] as const;
export type EnvConnectionNote = (typeof ENV_CONNECTION_NOTES)[number];

/**
 * `data.reason` of an INVALID_INPUT refusal:
 * - `envMissing`: the site's (or Project's) folder has no `.env`, or it can't be read safely (a link out of the
 *   folder, too large);
 * - `envNoDatabase`: it names no database (no `DB_CONNECTION`, and no `DATABASE_URL`);
 * - `envUnsupported`: its driver isn't mysql, mariadb, pgsql or sqlite;
 * - `envOutsideFolder`: an sqlite path that doesn't resolve inside the site's (or Project's) folder;
 * - `envChanged`: on Save or Test, the password in `.env` no longer matches the one the form was filled from (fill
 *   the form again);
 * - `proposalGone` (2.84.0): on Save or Test, the proposal the password came from expired, was dismissed or was saved
 *   already (type the password).
 */
export const ENV_CONNECTION_REASONS = [
  'envMissing',
  'envNoDatabase',
  'envUnsupported',
  'envOutsideFolder',
  'envChanged',
  'proposalGone',
] as const;
export type EnvConnectionReason = (typeof ENV_CONNECTION_REASONS)[number];

/** A proposal's id, which the core makes. */
export const ConnectionProposalIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

/**
 * Where a filled form's password is, in the core, never in the form:
 * - `env`: the site's `.env`, as the core read it then;
 * - `projectEnv` (2.84.0): the Project's root `.env`, likewise;
 * - `proposal` (2.84.0): the password an agent proposed, held with the proposal until it expires, is dismissed or is
 *   saved.
 *
 * `check` is opaque: a keyed hash the core alone can make, never the password or a plain hash of it.
 */
export type EnvPasswordSource =
  | { kind: 'env'; siteId: string; check: string }
  | { kind: 'projectEnv'; projectId: string; check: string }
  | { kind: 'proposal'; proposalId: string };

const check = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const id = z.string().min(1).max(64);
const siteEnvSource = z.strictObject({ kind: z.literal('env'), siteId: id, check });
const projectEnvSource = z.strictObject({ kind: z.literal('projectEnv'), projectId: id, check });

export const EnvPasswordSourceSchema = z.discriminatedUnion('kind', [
  siteEnvSource,
  projectEnvSource,
  z.strictObject({ kind: z.literal('proposal'), proposalId: ConnectionProposalIdSchema }),
]);

/** The Project environment a filled form's connection is linked to once saved. */
export const ConnectionLinkSchema = z.strictObject({
  projectId: z.string().min(1),
  environmentKey: EnvironmentKeySchema,
  tag: EnvironmentTagSchema,
});
export type ConnectionLink = z.infer<typeof ConnectionLinkSchema>;

const noSecret = ConnectionDraftSchema.refine(
  (draft) => draft.secrets === undefined,
  'No secret in a filled form',
);

/**
 * The connection form, filled from a site's `.env` or a Project's: the draft (no secret in it), where its password is
 * (`env` for a site's, `projectEnv` for a Project's; null when `.env` has none to use), the keys it came from, the
 * fields left blank and why, and the Project environment the new connection is linked to once saved (the site's, or
 * the Project's Local one), with that environment's tag already in the draft.
 */
export interface ConnectionFromEnv {
  draft: ConnectionDraft;
  passwordFrom: Exclude<EnvPasswordSource, { kind: 'proposal' }> | null;
  from: 'laravel' | 'databaseUrl';
  notes: { field: EnvConnectionField; note: EnvConnectionNote }[];
  /** Null for a site in no Project: the connection belongs to none. */
  link: ConnectionLink | null;
}

export const ConnectionFromEnvSchema = z.strictObject({
  draft: noSecret,
  passwordFrom: z.discriminatedUnion('kind', [siteEnvSource, projectEnvSource]).nullable(),
  from: z.enum(['laravel', 'databaseUrl']),
  notes: z
    .array(z.strictObject({ field: z.enum(ENV_CONNECTION_FIELDS), note: z.enum(ENV_CONNECTION_NOTES) }))
    .max(ENV_CONNECTION_FIELDS.length),
  link: ConnectionLinkSchema.nullable(),
});

/** Proposals one agent may have waiting; the next is refused `tooManyProposals`. */
export const CONNECTION_PROPOSALS_PER_CLIENT_MAX = 5;
/** Proposals waiting across every agent; the next is refused `tooManyProposals` too. */
export const CONNECTION_PROPOSALS_MAX = 20;
/** A proposal is gone this long after it was made, if the user hasn't saved or dismissed it. */
export const CONNECTION_PROPOSAL_TTL_MS = 30 * 60 * 1000;
/** A proposed field's length, as B7 caps a `.env` value. */
export const CONNECTION_PROPOSAL_TEXT_MAX = 255;
export const CONNECTION_PROPOSAL_URL_MAX = 2048;

/**
 * A connection an agent proposed, as a window lists it: the draft with no secret, whether the agent sent a password
 * (the form names it `{ kind: 'proposal', proposalId: id }`), and the agent's Project environment the new connection is
 * linked to once saved. The draft never carries anything that runs: no pre-connect command, startup SQL, SSH, tunnel,
 * sign-in or saved Server.
 */
export const ConnectionProposalSchema = z.strictObject({
  id: ConnectionProposalIdSchema,
  /** The agent's name as its client gave it: a label, never an identity. */
  client: McpAgentNameSchema,
  createdAt: McpInstantSchema,
  draft: noSecret.refine(
    (draft) =>
      draft.ssh === null &&
      (draft.preConnect ?? null) === null &&
      (draft.startupSql ?? null) === null &&
      (draft.tunnel ?? null) === null &&
      (draft.auth ?? null) === null &&
      (draft.sshServerId ?? null) === null,
    'Nothing in a proposed connection runs',
  ),
  hasPassword: z.boolean(),
  link: ConnectionLinkSchema.nullable(),
});
export type ConnectionProposal = z.infer<typeof ConnectionProposalSchema>;

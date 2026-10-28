import { z } from 'zod';

import {
  EnvironmentTagSchema,
  SafeModeLevelSchema,
  type EnvironmentTag,
  type SafeModeLevel,
} from './connections';
import { KillTargetSchema, type KillTarget } from './activity';
import { RungSchema, TeamOriginSchema, type Rung } from './protection';

// Spec 02 §2.8.

export type StatementKind = 'read' | 'write' | 'ddl' | 'transaction' | 'session' | 'unknown';
// 'dataLoss' (WP 4.1 for 5.12): a statement the schema diff knows loses data (a narrowed type, a dropped enum value).
// The classifier gives it only for Redshift's UNLOAD with CLEANPATH or ALLOWOVERWRITE, which deletes S3 objects
// (WP 5.6, 2.40.0). Like every reason but unknownStatement it makes the statement destructive.
// 'revokesAccess' (WP 5.11): a statement that removes access an account or role has now (a revoke, a lock, a rename, a
// narrowed attribute or a new password). The core sets it on users.apply; the classifier never gives it.
// 'ambiguousSql' (WP 5.6, 2.40.0): the dialect's two readings of a batch disagree on where a statement ends or what
// it is (Redshift's backslashes in strings). The statement is unknown, and destructive.
// 'reachesOutside' (WP 5.17, 2.42.0): for origin `ai` only, the gate's: the statement calls a function that reaches
// files, the network or SQL in a string, or spells a name the tokenizer can't read the way the server will. It makes
// the statement destructive, so it asks at every level, readOnly included. The classifier never gives it.
export type SafetyReason =
  | 'missingWhere'
  | 'drop'
  | 'truncate'
  | 'alterDrop'
  | 'deleteAll'
  | 'disablesReadOnly'
  | 'unknownStatement'
  | 'dataLoss'
  | 'revokesAccess'
  | 'ambiguousSql'
  | 'reachesOutside';

export interface Classification {
  kind: StatementKind;
  destructive: boolean;
  reasons: SafetyReason[];
  returnsRows: boolean; // best guess, used to decide result tabs
}

// 'startup' (database 1.x §7.3): a connection's startup SQL, allowed or rejected at every level, never confirmed.
// 'admin' (WP 4.1): `activity.kill` and `users.apply`. The gate decides it as it does `structure`; the console log
// shows it apart from structure edits.
// 'mcp' (WP 5.18): an agent's SQL over the MCP bridge. Reads at every level; writes only when the bridge allows them,
// at least as confirmDestructive; never confirmed, because the bridge can't ask anyone.
// 'ai' (WP 5.17, 2.42.0): editor text the user accepted from the AI. Every statement that isn't a read, and every
// destructive one, asks at every level, off included; readOnly rejects writes; otherwise the editor's rule.
export type SafetyOrigin =
  | 'editor'
  | 'grid'
  | 'structure'
  | 'import'
  | 'sqlFile'
  | 'restore'
  | 'app'
  | 'startup'
  | 'admin'
  | 'mcp'
  | 'ai';

export interface StatementSummary {
  index: number;
  sql: string;
  start: number; // offsets in the submitted text, before sqlOffset mapping
  end: number;
  classification: Classification;
}

export interface ConfirmationRequired {
  status: 'needsConfirmation';
  token: string;
  level: SafeModeLevel;
  environment: EnvironmentTag;
  connectionName: string;
  statements: StatementSummary[];
  requireTypedName: boolean; // production + at least one destructive statement
  // beyond spec §9 (suite principles §4.3, F3): the team floor that raised this decision, shown as "team: …".
  teamFloor?: { projectName: string; environmentKey: string; rung: Rung };
  // WP 4.1 (activity.kill): the session the statement ends, so the dialog names whose work stops.
  process?: KillTarget;
}

/** The default safe-mode level per environment (setting `safety.defaultLevels`, spec 02 §2.8). */
export const DEFAULT_SAFE_MODE_LEVELS: Readonly<Record<EnvironmentTag, SafeModeLevel>> = {
  local: 'confirmDestructive',
  development: 'confirmDestructive',
  testing: 'confirmDestructive',
  staging: 'confirmWrites',
  production: 'confirmWrites',
};

export const StatementKindSchema = z.enum(['read', 'write', 'ddl', 'transaction', 'session', 'unknown']);
export const SafetyReasonSchema = z.enum([
  'missingWhere',
  'drop',
  'truncate',
  'alterDrop',
  'deleteAll',
  'disablesReadOnly',
  'unknownStatement',
  'dataLoss',
  'revokesAccess',
  'ambiguousSql',
  'reachesOutside',
]);

export const ClassificationSchema = z.object({
  kind: StatementKindSchema,
  destructive: z.boolean(),
  reasons: z.array(SafetyReasonSchema),
  returnsRows: z.boolean(),
});

export const SafetyOriginSchema = z.enum([
  'editor',
  'grid',
  'structure',
  'import',
  'sqlFile',
  'restore',
  'app',
  'startup',
  'admin',
  'mcp',
  'ai',
]);

/** The origins `query.run` and `explain.plan` take (WP 5.17, 2.42.0): typed text, or text the user accepted from AI. */
export const RunOriginSchema = SafetyOriginSchema.extract(['editor', 'ai']);
export type RunOrigin = z.infer<typeof RunOriginSchema>;

export const StatementSummarySchema = z.object({
  index: z.number().int().nonnegative(),
  sql: z.string(),
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
  classification: ClassificationSchema,
});

export const ConfirmationRequiredSchema = z.object({
  status: z.literal('needsConfirmation'),
  token: z.string(),
  level: SafeModeLevelSchema,
  environment: EnvironmentTagSchema,
  connectionName: z.string(),
  statements: z.array(StatementSummarySchema),
  requireTypedName: z.boolean(),
  teamFloor: TeamOriginSchema.extend({ rung: RungSchema }).optional(),
  process: KillTargetSchema.optional(),
});

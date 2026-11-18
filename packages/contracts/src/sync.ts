import { z } from 'zod';

import { event, method, NoParams } from './catalog';
import { STARTUP_SQL_MAX_LENGTH } from './connections';
import { SuiteErrorSchema } from './errors';
import { LocalAbsolutePathSchema } from './paths';

// WP 5.20 (2.47.0, 02 §5.ax; plan `.superpowers/plans/2026-10-29-wp-5.20-sync.md` §5.1, approved in
// briefs/sync-plan.md): settings and connection sync through a folder or a git repository the user controls, with no
// account and no server of ours. The target, the scopes, the secrets mode and the passphrase are held by the core,
// never in settings, so no import or synced file can point sync somewhere new. The passphrase is write-only: reads
// return `hasPassphrase` and `passphraseSaved`. Its param is named `passphrase`, which SECRET_NAME_PATTERN matches,
// so the core logger redacts it.
//
// Never synced, whatever the scopes (plan §3.1): history, results, tabs, drafts, UI state, known hosts, snapshots, SQL
// file grants, pre-connect commands and their approvals, MCP and AI access and switches, Projects, Servers, sites,
// accounts and tokens, the timeline, notifications, the ledger, custom theme files, window bounds, and WP 5.2's
// driver and plugin folders (`<dataDir>/drivers/`, `<dataDir>/plugins/`) and tables (`plugin_installs`,
// `plugin_registry_cache`). Settings sync by allowlist (SYNC_SETTING_KEYS in settings.ts): a key added later stays on
// each computer until it is classed; 5.2's `plugins.registryUrl` is classed non-portable. Sync never deletes a stored secret, so no
// file carries a "complete" flag that could; the manifest's format version is pinned by the core (plan §3.2.2).

export const SYNC_SCOPES = ['connections', 'savedQueries', 'snippets', 'settings'] as const;
export type SyncScope = (typeof SYNC_SCOPES)[number];

export const SYNC_ENTITY_KINDS = [
  'connection',
  'group',
  'savedQuery',
  'savedQueryFolder',
  'snippet',
  'setting',
] as const;
export type SyncEntityKind = (typeof SYNC_ENTITY_KINDS)[number];

/** Why a synced version waits for the user on this computer instead of applying (plan §3.4). */
export const SYNC_HOLD_REASONS = [
  'runsCode',
  'endpointWithSecret',
  'lowersProtection',
  'bulkDelete',
] as const;
export type SyncHoldReason = (typeof SYNC_HOLD_REASONS)[number];

/**
 * `data.reason` of INVALID_INPUT, IO_ERROR, TOOL_NOT_FOUND or TOOL_FAILED from `sync.*`. `tooShort` and `tooLong` name
 * the passphrase rule for the UI's words; `sync.setPassphrase`'s schema enforces it, so its refusal carries
 * `data.issues`, not one of these.
 */
export const SYNC_REASONS = [
  'notChosen',
  'notEmpty',
  'notRepository',
  'foreignFiles',
  'repoBusy',
  'formatTooNew',
  'manifestInvalid',
  'targetMissing',
  'symlink',
  'tooLarge',
  'pushRejected',
  'gitNotFound',
  'gitTooOld',
  'gitFailed',
  'wrongPassphrase',
  'tooShort',
  'tooLong',
  'passphraseUnknown',
] as const;
export type SyncReason = (typeof SYNC_REASONS)[number];

/** Anyone who can read the folder can try passphrases offline against its verifier: hence the minimum. */
export const SYNC_PASSPHRASE_MIN = 12;
export const SYNC_PASSPHRASE_MAX = 1024;
/** Items the review list holds (the store keeps the newest), and items one `sync.resolve` takes. */
export const SYNC_ITEMS_MAX = 200;
/** Field changes one item lists. */
export const SYNC_CHANGES_MAX = 50;

/**
 * An entity id as a file name in the target (plan §3.2.1): lower case, so two names never collide on a
 * case-insensitive disk, and never a Windows device name. A local entity whose id doesn't match isn't synced and is
 * counted in `SyncStatus.skipped`.
 */
export const SYNC_ID_PATTERN = /^(?!(?:con|nul|aux|prn|com[1-9]|lpt[1-9])$)[0-9a-z_-]{1,64}$/;

export const SyncScopeSchema = z.enum(SYNC_SCOPES);
export const SyncEntityKindSchema = z.enum(SYNC_ENTITY_KINDS);
export const SyncHoldReasonSchema = z.enum(SYNC_HOLD_REASONS);
export const SyncSecretsModeSchema = z.enum(['exclude', 'encrypt']);
export type SyncSecretsMode = z.infer<typeof SyncSecretsModeSchema>;

/** A folder, or a git work tree, chosen in main's directory dialog with grant `sync`. */
export const SyncTargetSchema = z.strictObject({
  kind: z.enum(['folder', 'git']),
  path: LocalAbsolutePathSchema.max(4096),
});
export type SyncTarget = z.infer<typeof SyncTargetSchema>;

const timestamp = z.string().max(64);
const label = z.string().max(64);

export const SyncStatusSchema = z.strictObject({
  state: z.enum(['off', 'idle', 'syncing', 'error', 'needsPassphrase']),
  target: SyncTargetSchema.nullable(),
  scopes: z.array(SyncScopeSchema).max(SYNC_SCOPES.length),
  secrets: SyncSecretsModeSchema,
  hasPassphrase: z.boolean(),
  /** Sealed by main's safeStorage; false on a weak keyring, where the passphrase is asked for at each start. */
  passphraseSaved: z.boolean(),
  machine: z.strictObject({ id: z.string().max(64), label }).nullable(),
  lastSyncAt: timestamp.nullable(),
  error: SuiteErrorSchema.nullable(),
  /** Local entities left out: an id SYNC_ID_PATTERN refuses, or a file that failed its checks. */
  skipped: z.number().int().nonnegative(),
  items: z.strictObject({ conflicts: z.number().int().nonnegative(), held: z.number().int().nonnegative() }),
  git: z
    .strictObject({
      remoteHost: z.string().max(253).nullable(),
      branch: z.string().max(255).nullable(),
      upstream: z.boolean(),
    })
    .nullable(),
});
export type SyncStatus = z.infer<typeof SyncStatusSchema>;

/** One side of an item: null on the item when the entity is absent there. */
export const SyncSideSchema = z.strictObject({
  modifiedAt: timestamp,
  /** The computer's label. */
  machine: label,
  deleted: z.boolean(),
});
export type SyncSide = z.infer<typeof SyncSideSchema>;

export const SyncItemSchema = z.strictObject({
  id: z.string().max(128),
  type: z.enum(['conflict', 'held']),
  entity: z.strictObject({ kind: SyncEntityKindSchema, id: z.string().max(128), name: z.string().max(256) }),
  /** [] for a conflict. */
  reasons: z.array(SyncHoldReasonSchema).max(SYNC_HOLD_REASONS.length),
  local: SyncSideSchema.nullable(),
  remote: SyncSideSchema.nullable(),
  /** What differs, as text: never a secret value. */
  changes: z
    .array(
      z.strictObject({
        field: z.string().max(256),
        // As long as startup SQL may be, so a runsCode hold shows it in full: a folder can't hide code past a cut.
        local: z.string().max(STARTUP_SQL_MAX_LENGTH).nullable(),
        remote: z.string().max(STARTUP_SQL_MAX_LENGTH).nullable(),
      }),
    )
    .max(SYNC_CHANGES_MAX),
  at: timestamp,
});
export type SyncItem = z.infer<typeof SyncItemSchema>;

const distinct = (scopes: readonly string[]): boolean => new Set(scopes).size === scopes.length;

export const SYNC_METHODS = {
  'sync.status': method(NoParams, SyncStatusSchema, '5.20'),
  // INVALID_INPUT `notChosen` (no grant `sync`), `notEmpty`, `notRepository`, `foreignFiles` or `formatTooNew`;
  // TOOL_NOT_FOUND `gitNotFound` for a git target without git.
  'sync.configure': method(
    z.strictObject({
      target: SyncTargetSchema,
      scopes: z.array(SyncScopeSchema).min(1).max(SYNC_SCOPES.length).refine(distinct, 'Each scope once'),
      secrets: SyncSecretsModeSchema,
    }),
    SyncStatusSchema,
    '5.20',
  ),
  'sync.disable': method(NoParams, SyncStatusSchema, '5.20'),
  // The status after the run. UNSUPPORTED while sync is off.
  'sync.now': method(NoParams, SyncStatusSchema, '5.20'),
  // null forgets it. INVALID_INPUT `wrongPassphrase` (it doesn't open the folder's verifier) or `passphraseUnknown`
  // (`replace` without the current one set). A passphrase too short or too long is refused by this schema before any
  // handler runs, so that INVALID_INPUT carries `data.issues`, not `data.reason` `tooShort` or `tooLong`.
  'sync.setPassphrase': method(
    z.strictObject({
      passphrase: z.string().min(SYNC_PASSPHRASE_MIN).max(SYNC_PASSPHRASE_MAX).nullable(),
      replace: z.boolean().optional(),
    }),
    SyncStatusSchema,
    '5.20',
  ),
  'sync.items': method(
    NoParams,
    z.strictObject({ items: z.array(SyncItemSchema).max(SYNC_ITEMS_MAX) }),
    '5.20',
  ),
  // For a hold, `remote` applies it here and `local` keeps this computer's. NOT_FOUND for an unknown id.
  'sync.resolve': method(
    z.strictObject({
      itemIds: z.array(z.string().min(1).max(128)).min(1).max(SYNC_ITEMS_MAX),
      keep: z.enum(['local', 'remote']),
    }),
    SyncStatusSchema,
    '5.20',
  ),
} as const;

export const SYNC_EVENTS = {
  'sync.changed': event(SyncStatusSchema, 'broadcast'),
} as const;

import { z } from 'zod';

import { Sha256HexSchema } from '#contracts/protection';
import { utf8Text } from '#contracts/text';
import { SiteArgvSchema } from './sites';

// Local sites design §7.3 and the Phase 3 plan §3.2 (WP 13.16, 2.32.0): the opt-in changes to the user's system.
// Each is previewed (the exact files, contents and commands), approved at the `provision` rung, applied with exactly
// one OS prompt, read back, and recorded, so Undo removes exactly what {brand} wrote. Apply and Undo carry the
// preview's hash: a plan that changed since the user saw it is refused (PREVIEW_REQUIRED).

export const SYSTEM_CHANGE_KINDS = ['testNames', 'caTrust', 'lowPorts'] as const;
export type SystemChangeKind = (typeof SYSTEM_CHANGE_KINDS)[number];

export const SYSTEM_MECHANISMS = [
  'resolverFile', // macOS /etc/resolver/test
  'resolvedDropIn', // a systemd-resolved drop-in
  'hostsBlock', // a marked block in the hosts file, main sites only
  'userKeychain', // macOS login keychain, user trust
  'userRootStore', // Windows current user's root store
  'systemStore', // the Linux system store (plus NSS databases)
  'sysctl', // Linux ip_unprivileged_port_start
] as const;
export type SystemMechanism = (typeof SYSTEM_MECHANISMS)[number];

export const SYSTEM_PROBLEMS = [
  'elevationCancelled',
  'elevationFailed',
  'noElevation', // no pkexec or polkit agent: the manual path
  'changedOutside', // the file changed since the preview, or since {brand} wrote it
  'portBusy',
  'unsupportedDistro',
  'weakSecretBackend', // the CA's key would be stored with Linux's basic_text backend
] as const;
export type SystemProblem = (typeof SYSTEM_PROBLEMS)[number];

export const SYSTEM_STATES = ['off', 'on', 'drifted'] as const;

/** A `.test` name {brand} may write to the hosts file or a resolver: lowercase labels under `test`. */
export const TEST_NAME_PATTERN = /^[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63})*\.test$/;

export const MAX_SYSTEM_FILE_BYTES = 64 * 1024;
export const MAX_SYSTEM_STEPS = 32;

/** One step of a change, as the preview shows it and the core runs it (the admin ones in one elevated script). */
export type SystemStep =
  | { action: 'writeFile'; path: string; content: string; admin: boolean }
  | { action: 'removeFile'; path: string; expectSha256: string; admin: boolean }
  | { action: 'replaceFile'; path: string; content: string; expectSha256: string; admin: boolean }
  | { action: 'run'; argv: string[]; admin: boolean };

export interface SystemChange {
  kind: SystemChangeKind;
  // lowPorts is a system change on Linux only. Elsewhere it is `available: false`: macOS and Windows let {brand} bind
  // ports 80 and 443 without admin, so turning them on just sets sites.routerPort and sites.httpsPort (plan §3.2.4).
  available: boolean;
  state: (typeof SYSTEM_STATES)[number];
  mechanism: SystemMechanism | null;
  appliedAt: string | null;
  problem: SystemProblem | null;
  detail: { names?: string[]; fingerprint?: string; nss?: number; manual?: boolean };
}

export interface SystemPreview {
  previewHash: string;
  kind: SystemChangeKind;
  undo: boolean;
  mechanism: SystemMechanism | null;
  steps: SystemStep[];
  manual: boolean; // no way to ask for admin here: the user runs `script` themselves, then presses Check
  script: string | null;
}

export const SystemChangeKindSchema = z.enum(SYSTEM_CHANGE_KINDS);
export const SystemMechanismSchema = z.enum(SYSTEM_MECHANISMS);

const absolutePath = z
  .string()
  .min(1)
  .max(4096)
  .refine((p) => p.startsWith('/') || /^[A-Za-z]:\\/.test(p), 'An absolute path');
const content = utf8Text(MAX_SYSTEM_FILE_BYTES, 'A file’s content');

export const SystemStepSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('writeFile'), path: absolutePath, content, admin: z.boolean() }),
  z.object({
    action: z.literal('removeFile'),
    path: absolutePath,
    expectSha256: Sha256HexSchema,
    admin: z.boolean(),
  }),
  z.object({
    action: z.literal('replaceFile'),
    path: absolutePath,
    content,
    expectSha256: Sha256HexSchema,
    admin: z.boolean(),
  }),
  z.object({ action: z.literal('run'), argv: SiteArgvSchema, admin: z.boolean() }),
]);

export const SystemChangeSchema = z.object({
  kind: SystemChangeKindSchema,
  available: z.boolean(),
  state: z.enum(SYSTEM_STATES),
  mechanism: SystemMechanismSchema.nullable(),
  appliedAt: z.string().min(1).max(64).nullable(),
  problem: z.enum(SYSTEM_PROBLEMS).nullable(),
  detail: z.object({
    names: z.array(z.string().regex(TEST_NAME_PATTERN).max(253)).max(1000).optional(),
    fingerprint: Sha256HexSchema.optional(),
    nss: z.number().int().nonnegative().max(64).optional(),
    manual: z.boolean().optional(),
  }),
});

export const SystemPreviewSchema = z.object({
  previewHash: Sha256HexSchema,
  kind: SystemChangeKindSchema,
  undo: z.boolean(),
  mechanism: SystemMechanismSchema.nullable(),
  steps: z.array(SystemStepSchema).max(MAX_SYSTEM_STEPS),
  manual: z.boolean(),
  script: utf8Text(MAX_SYSTEM_FILE_BYTES * 2, 'The manual script').nullable(),
});

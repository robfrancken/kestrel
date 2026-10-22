import { z } from 'zod';

import { LocalAbsolutePathSchema } from '#contracts/paths';
import { ENVIRONMENT_KEY_PATTERN } from '#contracts/projects';

// Run-code design §3.3 and §10: where a run happens. Environments name their target in the `code` section of the
// project file; a global scratchpad runs in a local folder picked with "Local folder…".

/** 'sites' is reserved for the sites applet: it parses, so a later version's file still loads, but v1 never runs it. */
export type CodeTargetKind = 'local' | 'server' | 'docker' | 'sites';

/**
 * One entry of code.environments in the project file. No secrets and no ids: the Server comes from the
 * environment's shared/server link.
 */
export type CodeEnvironmentSettings =
  | { target: 'local' }
  | { target: 'server'; path: string } // absolute POSIX path on the server
  // path is absolute in the container; composeFile is relative to the Project folder
  | { target: 'docker'; service: string; path: string; composeFile?: string }
  | { target: 'sites'; [key: string]: unknown }; // reserved: kept as written, never run in v1

/** The project file's `code` key. Keys this version doesn't know are kept. */
export interface CodeProjectSection {
  environments: Record<string, CodeEnvironmentSettings>;
  [key: string]: unknown;
}

/**
 * code.run's explicit target: a folder picked with "Local folder…" (§6 toolbar), or a local site by its id (local sites
 * design §6.3, 2.28.0: its folder, its PHP and its environment). Widen additively later.
 */
export type CodeRunTarget = { kind: 'local'; path: string } | { kind: 'site'; siteId: string }; // path: absolute

/** Why a run in this environment would fail with the status targetInvalid. noSite: no site answers for it. */
export type CodeEnvironmentProblem =
  'noServer' | 'severalServers' | 'invalidSection' | 'unsupportedTarget' | 'folderMissing' | 'noSite';

export interface CodeEnvironmentInfo {
  environmentKey: string;
  settings: CodeEnvironmentSettings; // { target: 'local' } when the file has no entry
  source: 'file' | 'default';
  serverName: string | null; // the linked Server's name, for server targets
  problem: CodeEnvironmentProblem | null;
}

const posixAbsolute = z.string().startsWith('/');
// Shared with explain.export since WP 5.9 (paths.ts).
export { LocalAbsolutePathSchema };
/** Relative to the Project folder and inside it: no leading separator, drive or '..' segment. */
const projectRelative = z
  .string()
  .min(1)
  .refine(
    (path) => !/^(?:[\\/]|[A-Za-z]:)/.test(path) && !path.split(/[\\/]/).includes('..'),
    'Must be a path inside the Project folder',
  );

/** A Compose service name (Compose's own pattern): it ends up in a docker compose command line. */
const composeService = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/);

export const CodeTargetKindSchema = z.enum(['local', 'server', 'docker', 'sites']);

export const CodeEnvironmentSettingsSchema = z.discriminatedUnion('target', [
  z.strictObject({ target: z.literal('local') }),
  z.strictObject({ target: z.literal('server'), path: posixAbsolute }),
  z.strictObject({
    target: z.literal('docker'),
    service: composeService,
    path: posixAbsolute,
    composeFile: projectRelative.optional(),
  }),
  z.looseObject({ target: z.literal('sites') }),
]);

export const CodeProjectSectionSchema = z.looseObject({
  environments: z
    .record(z.string().regex(ENVIRONMENT_KEY_PATTERN), CodeEnvironmentSettingsSchema)
    .default(() => ({})),
});

export const CodeRunTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('local'), path: LocalAbsolutePathSchema }),
  z.object({ kind: z.literal('site'), siteId: z.string().min(1).max(64) }),
]);

export const CodeEnvironmentProblemSchema = z.enum([
  'noServer',
  'severalServers',
  'invalidSection',
  'unsupportedTarget',
  'folderMissing',
  'noSite',
]);

export const CodeEnvironmentInfoSchema = z.object({
  environmentKey: z.string(),
  settings: CodeEnvironmentSettingsSchema,
  source: z.enum(['file', 'default']),
  serverName: z.string().nullable(),
  problem: CodeEnvironmentProblemSchema.nullable(),
});

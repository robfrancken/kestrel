import { z } from 'zod';

// The PHP runtimes the core finds on this computer (local sites design §6.1; shared core, packages/core/src/runtimes),
// shared by `sites` (sites.runtimes: what can serve a site) and, from 2.77.0, `code` (code.runtimes: what can run
// code). Moved here from the sites applet's contract under their old names, so neither applet names the other's types.

/** At most this many runtimes of a kind are listed. */
export const MAX_RUNTIMES = 64;

/**
 * A script that runs the runtime in a container or VM: listed, never used to serve (§6.1, D11). 2.77.0: Lerd's `php`
 * wrapper can run code (code.runtimes, `runsCode`).
 */
export const RUNTIME_WRAPPERS = ['lerd', 'sail', 'container'] as const;
export type RuntimeWrapper = (typeof RUNTIME_WRAPPERS)[number];

export const PHP_SOURCES = [
  'path',
  'herd',
  'homebrew',
  'macports',
  'scoop',
  'laragon',
  'xampp',
  'system',
  'picked',
  'managed',
] as const;
export type PhpSource = (typeof PHP_SOURCES)[number];

export interface PhpRuntime {
  binary: string; // absolute path
  version: string; // PHP_VERSION; '' for a wrapper, which isn't run to find it
  source: PhpSource;
  wrapper: RuntimeWrapper | null;
  usable: boolean; // can serve a site
}

export const RuntimeWrapperSchema = z.enum(RUNTIME_WRAPPERS);

export const PhpRuntimeSchema = z.object({
  binary: z.string().min(1).max(4096),
  version: z.string().max(200),
  source: z.enum(PHP_SOURCES),
  wrapper: RuntimeWrapperSchema.nullable(),
  usable: z.boolean(),
});

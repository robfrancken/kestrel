import type { CodePhpRuntime, PhpRuntime, Settings } from '@suite/contracts';

import { dockerServices } from '#core/containers/compose';
import type { ApproveProgram } from '#core/programs/approve';
import { detectProject } from '#core/projects/detect';
import { findPhp, type PhpBinary } from '#core/runtimes';

// code.detect (run-code design §5, §10): reads files and runs only `php -r 'echo PHP_VERSION;'` and
// `docker compose config --services`; never project code. The code.phpBinary setting runs once `approve` passed it.
// code.runtimes (B9): the PHP picker's list, the runtimes discovery found (local sites design §3.2), none of them run.

export interface CodeDetection {
  php: PhpBinary | null;
  laravel: boolean;
  dockerServices: string[];
}

export async function detectCode(
  folder: string | null,
  settings: Settings,
  approve: ApproveProgram,
): Promise<CodeDetection> {
  const [php, facts, services] = await Promise.all([
    findPhp(settings['code.phpBinary'], approve),
    folder === null ? null : detectProject(folder),
    folder === null ? [] : dockerServices(folder),
  ]);
  return {
    php: php && { binary: php.binary, version: php.version },
    laravel: facts?.laravel ?? false,
    dockerServices: services,
  };
}

/** Each runtime with whether code runs through it: one that serves sites, and Lerd's wrapper, in its container. */
export const codeRuntimes = (php: readonly PhpRuntime[]): CodePhpRuntime[] =>
  php.map((runtime) => ({ ...runtime, runsCode: runtime.usable || runtime.wrapper === 'lerd' }));

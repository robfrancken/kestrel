import type { Settings } from '@suite/contracts';

import { dockerServices } from '#core/containers/compose';
import type { ApproveProgram } from '#core/programs/approve';
import { detectProject } from '#core/projects/detect';
import { findPhp, type PhpBinary } from '#core/runtimes';

// code.detect (run-code design §5, §10): reads files and runs only `php -r 'echo PHP_VERSION;'` and
// `docker compose config --services`; never project code. The code.phpBinary setting runs once `approve` passed it.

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
  return { php, laravel: facts?.laravel ?? false, dockerServices: services };
}

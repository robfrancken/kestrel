import type { Settings } from '@suite/contracts';

import { detectProject } from '#core/projects/detect';
import { dockerServices } from './docker';
import { findPhp, type PhpBinary } from './php';

// code.detect (run-code design §5, §10): reads files and runs only `php -r 'echo PHP_VERSION;'` and
// `docker compose config --services`; never project code.

export interface CodeDetection {
  php: PhpBinary | null;
  laravel: boolean;
  dockerServices: string[];
}

export async function detectCode(folder: string | null, settings: Settings): Promise<CodeDetection> {
  const [php, facts, services] = await Promise.all([
    findPhp(settings['code.phpBinary']),
    folder === null ? null : detectProject(folder),
    folder === null ? [] : dockerServices(folder),
  ]);
  return { php, laravel: facts?.laravel ?? false, dockerServices: services };
}

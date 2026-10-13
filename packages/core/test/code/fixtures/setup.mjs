// Prepares the code runner's fixture apps (run-code design §7): installs the Laravel fixture's dependencies and
// seeds its SQLite databases when `vendor/` is missing, and builds the plain fixture's autoloader. Without `php` or
// `composer` it prints a notice and exits 0: the loader tests skip themselves then.
//
//   pnpm --filter @suite/core code:fixtures            (or `pnpm code:fixtures` from the repository root)

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const laravel = join(here, 'laravel');
const plain = join(here, 'plain');

const available = (command) => {
  const result = spawnSync(command, ['--version'], { stdio: 'ignore', shell: process.platform === 'win32' });
  return result.status === 0;
};

const run = (command, args, cwd) => {
  console.log(`> ${command} ${args.join(' ')}   (in ${cwd})`);
  const result = spawnSync(command, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' });
  if (result.status !== 0) {
    console.error(`code:fixtures: \`${command} ${args.join(' ')}\` failed`);
    process.exit(result.status ?? 1);
  }
};

const missing = ['php', 'composer'].filter((tool) => !available(tool));
if (missing.length > 0) {
  console.log(
    `code:fixtures: ${missing.join(' and ')} not found on PATH; skipping (the loader tests skip too).`,
  );
  process.exit(0);
}

if (!existsSync(join(laravel, 'vendor', 'autoload.php'))) {
  run('composer', ['install', '--no-interaction', '--no-progress', '--no-dev'], laravel);
  run('php', ['artisan', 'migrate:fresh', '--seed', '--force', '--no-interaction'], laravel);
}

run('composer', ['dump-autoload', '--no-interaction'], plain);

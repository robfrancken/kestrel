// `pnpm ui:add <component…>` (or `pnpm ui:add --all`): installs shadcn-vue components into src/ui with the pinned
// CLI, then fits them to this repository: imports that follow the import rule (relative up to a sibling folder,
// #ui-kit/ deeper), Prettier formatting, and Common* wrappers for any new parts (spec 03 §2.4). Pass --overwrite to
// update existing components.
import { execFileSync } from 'node:child_process';
import path from 'node:path';

import { relativizeTree } from './relativize.mjs';
import { generate } from './wrap.mjs';

/** Pinned so `ui:add` is reproducible (WP 0.3 risk "Pin the CLI"). Bump it deliberately, in its own PR. */
export const SHADCN_VUE_CLI = 'shadcn-vue@2.8.2';

const packageRoot = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
if (args.length === 0) {
  console.error('Usage: pnpm ui:add <component…> | --all [--overwrite]');
  process.exit(2);
}

/** @param {string[]} commandArgs */
const pnpm = (commandArgs) =>
  execFileSync('pnpm', commandArgs, {
    cwd: packageRoot,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });

pnpm(['dlx', SHADCN_VUE_CLI, 'add', '--yes', ...args]);
const srcDir = path.join(packageRoot, 'src');
const relativized = relativizeTree(path.join(srcDir, 'ui'), srcDir);
pnpm(['exec', 'prettier', '--write', '--log-level', 'warn', 'src/ui']);
const result = await generate();
console.log(
  `ui:add: ${relativized} files' imports fitted to the import rule; ${result.written.length} wrappers written, ` +
    `${result.kept.length} customized wrappers kept.`,
);

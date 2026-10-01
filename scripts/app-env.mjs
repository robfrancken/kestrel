#!/usr/bin/env node
// Runs a command that launches Electron as an app. Editors and tools built on Electron (VS Code, Superset…) often
// export ELECTRON_RUN_AS_NODE=1, which would make Electron start as plain Node, so this removes it first.
// Usage: node scripts/app-env.mjs <command> [args…]
import { spawn } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * A copy of `env` without ELECTRON_RUN_AS_NODE.
 * @param {NodeJS.ProcessEnv} env
 * @returns {NodeJS.ProcessEnv}
 */
export function appEnvironment(env) {
  const copy = { ...env };
  delete copy['ELECTRON_RUN_AS_NODE'];
  return copy;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, ...args] = process.argv.slice(2);
  if (!command) {
    console.error('Usage: node scripts/app-env.mjs <command> [args…]');
    process.exit(2);
  }
  const child = spawn(command, args, {
    stdio: 'inherit',
    env: appEnvironment(process.env),
    // Windows needs a shell to find `.cmd` shims such as electron-vite.cmd; absolute paths don't.
    shell: process.platform === 'win32' && !path.isAbsolute(command),
  });
  child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
}

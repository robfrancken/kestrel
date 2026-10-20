import path from 'node:path';

import { INHERITED_SECRETS } from '#core/util/child-env';

// A local child's environment (run-code design §3.3, local sites design §5.1): the core's own, without the app's
// variables, and for a site with its PHP's and Node's folders first on PATH.

/**
 * The core's environment without the app's own variables, and without the database secrets a child must never
 * inherit (INHERITED_SECRETS, whatever their case: Windows names ignore it).
 */
export function childEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const secrets = new Set(INHERITED_SECRETS);
  return Object.fromEntries(
    Object.entries(env).filter(
      ([key]) => !key.startsWith('ELECTRON_') && !key.startsWith('SUITE_') && !secrets.has(key.toUpperCase()),
    ),
  );
}

/**
 * `env` with the binaries' folders first on PATH, each folder once, so the `php` a Composer or artisan script runs is
 * the site's. Windows keeps the variable's own name (`Path`) and compares folders without case.
 */
export function withRuntimePath(
  env: NodeJS.ProcessEnv,
  binaries: readonly string[],
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  if (binaries.length === 0) return { ...env };
  const windows = platform === 'win32';
  const flavour = windows ? path.win32 : path.posix;
  const fold = (text: string) => (windows ? text.toLowerCase() : text);
  const names = Object.keys(env).filter((name) => fold(name) === fold('PATH'));
  const name = names[0] ?? (windows ? 'Path' : 'PATH');
  const seen = new Set<string>();
  const folders = [
    ...binaries.map((binary) => flavour.dirname(binary)),
    ...(env[name] ?? '').split(flavour.delimiter),
  ].filter((folder) => {
    if (folder === '' || seen.has(fold(folder))) return false;
    seen.add(fold(folder));
    return true;
  });
  const rest = Object.entries(env).filter(([key]) => !names.includes(key));
  return { ...Object.fromEntries(rest), [name]: folders.join(flavour.delimiter) };
}

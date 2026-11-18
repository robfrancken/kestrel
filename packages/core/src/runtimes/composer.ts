import path from 'node:path';

import type { RuntimeWrapper } from '@suite/contracts';

import { classifyScript, SCRIPT_HEAD_BYTES, type RuntimeFileSystem } from './wrappers';

// Composer for a site's PHP (local sites design §10.4, §9.1; #911's note): found as PHP is, then run by the site's own
// PHP, `{php} {composer}`. A wrapper script is never run: Lerd's `composer` runs `lerd composer` in its container,
// which ignores the site's PHP, may not reach its folder and fails while the container is down. Composer itself is a
// PHP file, `composer` or `composer.phar` (a phar starts with its PHP stub); any other script, one that picks its own
// php, is passed over too.

export interface ComposerSearch {
  pathEnv: string | undefined;
  platform: NodeJS.Platform;
  fs: RuntimeFileSystem;
  /** Searched after PATH, in order. */
  extraDirs?: readonly string[];
}

/** The Composer to run, or why there is none: the first wrapper passed over, when one was. */
export type FoundComposer = { file: string } | { file: null; wrapper: RuntimeWrapper | null };

/** The names tried in each folder, in order. */
const NAMES = ['composer', 'composer.phar'] as const;

/** Whether `file` is PHP: its first 4 KB open PHP (a phar's stub, Composer's own `bin/composer`). */
const isPhpFile = (file: string, fs: RuntimeFileSystem): boolean =>
  fs.head(file, SCRIPT_HEAD_BYTES)?.toString('latin1').includes('<?php') ?? false;

/** The first Composer that is a PHP file, in PATH's order and then `extraDirs`, passing over wrappers. */
export function findComposer(search: ComposerSearch): FoundComposer {
  const windows = search.platform === 'win32';
  const flavour = windows ? path.win32 : path.posix;
  const dirs = [
    ...(search.pathEnv ?? '').split(windows ? ';' : ':').filter(Boolean),
    ...(search.extraDirs ?? []),
  ];
  let wrapper: RuntimeWrapper | null = null;
  for (const dir of dirs)
    for (const name of NAMES) {
      const file = flavour.join(dir, name);
      if (!search.fs.isFile(file)) continue;
      // PHP first: a phar's manifest can hold any word, and a container's shim is never PHP.
      if (isPhpFile(file, search.fs)) return { file };
      const found = classifyScript(file, search.fs, search.platform);
      if (found.kind === 'wrapper') wrapper ??= found.wrapper;
    }
  return { file: null, wrapper };
}

/** Each wrapper's shim, as the message names it. */
const SHIMS: Readonly<Record<RuntimeWrapper, string>> = {
  lerd: 'Lerd’s container shim',
  sail: 'Sail’s container shim',
  container: 'a Docker or Podman shim',
};

/** Why no Composer runs: only a wrapper's shim was found, or nothing. */
export function composerMissing(wrapper: RuntimeWrapper | null): { message: string; hint: string } {
  return {
    message:
      wrapper === null
        ? 'Composer wasn’t found'
        : `Composer wasn’t found: only ${SHIMS[wrapper]}, which doesn’t run with this site’s PHP.`,
    hint: 'Install Composer.',
  };
}

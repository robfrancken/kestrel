import { parseCargoLock } from './cargo';
import { parseComposerInstalled, parseComposerLock } from './composer';
import { parseGoMod } from './go';
import { parsePackageLock, parsePnpmLock, parseYarnLock } from './npm';
import { parsePipfileLock, parsePoetryLock, parseRequirements } from './python';
import { parseGemfileLock } from './ruby';
import { keep, scopeOf, type FoundPackage, type InventoryFile, type LockfileFormat } from './types';

// Monitor applet design §4.6 step 1 (WP 16.10): a lockfile's text as an inventory file, whichever computer it came
// from: each format parsed with its schema, its packages kept as the contract allows them. A file that fails its
// schema is `unparsable`, with no packages.

function json(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function parsed(format: LockfileFormat, text: string, file: string): FoundPackage[] | null {
  switch (format) {
    case 'composerInstalled':
      return parseComposerInstalled(json(text));
    case 'composerLock':
      return parseComposerLock(json(text));
    case 'packageLock':
      return parsePackageLock(json(text));
    case 'pnpmLock':
      return parsePnpmLock(text);
    case 'yarnLock':
      return parseYarnLock(text);
    case 'poetryLock':
      return parsePoetryLock(text);
    case 'pipfileLock':
      return parsePipfileLock(json(text));
    case 'requirements':
      return parseRequirements(text, file);
    case 'gemfileLock':
      return parseGemfileLock(text);
    case 'goMod':
      return parseGoMod(text);
    case 'cargoLock':
      return parseCargoLock(text);
  }
}

/**
 * A lockfile read whole (at most 16 MiB), as the inventory lists it. A parser that throws on a hostile file makes it
 * `unparsable` too, never the whole inventory's failure (security review).
 */
export function lockfileOf(format: LockfileFormat, file: string, text: string): InventoryFile {
  let found: FoundPackage[] | null;
  try {
    found = parsed(format, text.replace(/^\uFEFF/, ''), file);
  } catch {
    found = null;
  }
  return {
    scope: scopeOf(format),
    format,
    file,
    state: found === null ? 'unparsable' : 'ok',
    packages: found === null ? [] : keep(found),
  };
}

/** A lockfile that couldn't be read whole: unreadable, or over 16 MiB. */
export const unreadLockfile = (
  format: LockfileFormat,
  file: string,
  state: 'unreadable' | 'tooLarge',
): InventoryFile => ({ scope: scopeOf(format), format, file, state, packages: [] });

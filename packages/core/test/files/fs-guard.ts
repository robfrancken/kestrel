import { symlinkSync, unlinkSync } from 'node:fs';
import path from 'node:path';

import { afterEach, vi } from 'vitest';

// Re-check of #106 (ROB-121): tests that lead a path into /net or /proc (a link to / or to /net/<host>) must never
// really go there, since that mounts a host or follows a magic link. A test file mocks node:fs/promises with
// `guardedFs`:
//
//   vi.mock('node:fs/promises', async (original) => (await import('./fs-guard')).guardedFs(await original()));
//
// lstat, readlink, realpath and stat are then spies (`touchedPaths`). A call that would reach /net or /proc, by its
// text or through a link a test made out of its temp folder (useLinksOut), fails ENOENT without touching anything and
// is listed in `offLimits()`. Other paths aren't walked, so the guard costs nothing where no such link is.

type FsPromises = typeof import('node:fs/promises');
type Spied = 'lstat' | 'readlink' | 'realpath' | 'stat';
const SPIED: readonly Spied[] = ['lstat', 'readlink', 'realpath', 'stat'];
/** Whether a call on the path follows its last part too (lstat and readlink don't). */
const FOLLOWS: Record<Spied, boolean> = { lstat: false, readlink: false, realpath: true, stat: true };
const OFF_LIMITS = /^\/(?:net|proc)(?:\/|$)/;
const MAX_LINKS = 40;

const attempts: string[] = [];
/** The links useLinksOut made, which lead out of their test's temp folder. */
const linksOut = new Set<string>();
/** Whether `file` is one of linksOut or under one. */
const throughLinkOut = (file: string): boolean =>
  [...linksOut].some((link) => file === link || file.startsWith(link + path.sep));

/** The paths of the calls refused since `clearTouched()` because they would have reached /net or /proc. */
export const offLimits = (): string[] => [...attempts];

/**
 * Whether `file`, with every link on its way followed (with the real, unspied lstat and readlink), is in /net or
 * /proc. Each part is checked before it is looked at.
 */
async function leadsOffLimits(file: string, real: FsPromises): Promise<boolean> {
  let current = path.resolve(file);
  for (let links = 0; links <= MAX_LINKS; links++) {
    const { root } = path.parse(current);
    const parts = current
      .slice(root.length)
      .split(path.sep)
      .filter((part) => part !== '');
    let next: string | null = null;
    for (let index = 0; index < parts.length && next === null; index++) {
      const at = path.join(root, ...parts.slice(0, index + 1));
      if (OFF_LIMITS.test(at)) return true;
      try {
        if ((await real.lstat(at)).isSymbolicLink())
          next = path.resolve(path.dirname(at), await real.readlink(at), ...parts.slice(index + 1));
      } catch {
        return false;
      }
    }
    if (next === null) return false;
    current = next;
  }
  return false;
}

/** `real` with lstat, readlink, realpath and stat spied, and refusing (ENOENT, unread) anything in /net or /proc. */
export function guardedFs(real: FsPromises): FsPromises {
  const spy = (name: Spied) => {
    const call = real[name] as (file: unknown, ...rest: unknown[]) => Promise<unknown>;
    return vi.fn(async (file: unknown, ...rest: unknown[]) => {
      const target = path.resolve(String(file));
      const off =
        OFF_LIMITS.test(target) ||
        (throughLinkOut(target) &&
          (await leadsOffLimits(FOLLOWS[name] ? target : path.dirname(target), real)));
      if (off) {
        attempts.push(target);
        throw Object.assign(new Error(`ENOENT: not touched in tests, ${name} '${target}'`), {
          code: 'ENOENT',
        });
      }
      return call(file, ...rest);
    });
  };
  return { ...real, ...Object.fromEntries(SPIED.map((name) => [name, spy(name)])) };
}

/** Clears the spies' calls and the refused calls. */
export function clearTouched(): void {
  vi.clearAllMocks();
  attempts.length = 0;
}

/** Every path the spied calls were given since `clearTouched()`, refused ones included. */
export const touchedPaths = (fs: FsPromises): string[] =>
  SPIED.flatMap((name) =>
    vi.mocked(fs[name] as (file: unknown) => Promise<unknown>).mock.calls.map((call) => String(call[0])),
  );

/** Whether `file` is /net or under it, where the automounter mounts hosts. */
export const underNet = (file: string): boolean => file === '/net' || file.startsWith('/net/');

/** A link at `at` to `target`, skipping the test where links need a privilege (Windows without developer mode). */
export function symlinkOrSkip(target: string, at: string, skip: (note: string) => void): void {
  try {
    symlinkSync(target, at);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EPERM') skip('symlinks need a privilege here');
    else throw error;
  }
}

/**
 * For a describe block whose tests link out of their temp folder (to / or /net): symlinkOrSkip, with each link removed
 * after its test, before the outer blocks' clean-up.
 */
export function useLinksOut(): (target: string, at: string, skip: (note: string) => void) => void {
  const made: string[] = [];
  afterEach(() => {
    for (const at of made.splice(0)) {
      unlinkSync(at);
      linksOut.delete(at);
    }
  });
  return (target, at, skip) => {
    symlinkOrSkip(target, at, skip);
    made.push(at);
    linksOut.add(path.resolve(at));
  };
}

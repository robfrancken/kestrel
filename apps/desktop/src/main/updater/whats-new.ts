import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// "What's new" after an update (WP 3.4 item 4): the last version that ran is kept in a small JSON file in the
// data folder; when the running version is newer, the bundled changelog excerpt (resources/whats-new.md) is shown
// once.

/** Semantic-version order: numeric parts, then a prerelease sorts before its release (1.1.0-beta.1 < 1.1.0). */
export function compareVersions(a: string, b: string): number {
  const split = (version: string): [number[], string[] | null] => {
    const [core = '', pre] = version.replace(/^v/, '').split(/-(.*)/s, 2);
    return [core.split('.').map((part) => Number(part) || 0), pre ? pre.split('.') : null];
  };
  const [coreA, preA] = split(a);
  const [coreB, preB] = split(b);
  for (let i = 0; i < 3; i += 1) {
    const diff = (coreA[i] ?? 0) - (coreB[i] ?? 0);
    if (diff !== 0) return diff;
  }
  if (!preA || !preB) return preA ? -1 : preB ? 1 : 0;
  for (let i = 0; i < Math.max(preA.length, preB.length); i += 1) {
    const x = preA[i];
    const y = preB[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const numeric = /^\d+$/.test(x) && /^\d+$/.test(y);
    const diff = numeric ? Number(x) - Number(y) : x.localeCompare(y);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** True only after an update: a first run (nothing stored) shows nothing. */
export function shouldShowWhatsNew(lastRun: string | null, current: string): boolean {
  return lastRun !== null && compareVersions(lastRun, current) < 0;
}

export function createLastRunStore(file: string): { read(): string | null; write(version: string): void } {
  return {
    read() {
      try {
        const data = JSON.parse(readFileSync(file, 'utf8')) as { lastRunVersion?: unknown };
        return typeof data.lastRunVersion === 'string' ? data.lastRunVersion : null;
      } catch {
        return null;
      }
    },
    write(version) {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, `${JSON.stringify({ lastRunVersion: version })}\n`);
    },
  };
}

/** The bundled excerpt, trimmed; null when it is missing or empty. */
export function readWhatsNew(file: string): string | null {
  try {
    return readFileSync(file, 'utf8').trim() || null;
  } catch {
    return null;
  }
}

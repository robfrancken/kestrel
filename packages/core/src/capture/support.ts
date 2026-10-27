import path from 'node:path';

import type { CaptureAppUnsupportedReason } from '@suite/contracts';

import { readTextNoFollow } from '#core/files/read';

// Capture and snapshot design §4.3 "Versions" (and the #359 review's note): the app side records Laravel 10 and later
// only, and never under Octane, whose workers outlive a request. `sites` adds `notLaravel` and `notRunHere`, which it
// knows from its detection; this reads what the project's Composer files say.

const COMPOSER_MAX_BYTES = 8 * 1024 * 1024;

const json = async (file: string): Promise<unknown> => {
  const text = await readTextNoFollow(file, COMPOSER_MAX_BYTES).catch(() => null);
  if (text === null) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
};
const recordOf = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** Why a Laravel site's app side can't record, from its Composer files, or null when it can (or they don't say). */
export async function laravelSupport(root: string): Promise<CaptureAppUnsupportedReason | null> {
  const manifest = recordOf(await json(path.join(root, 'composer.json')));
  if ('laravel/octane' in recordOf(manifest['require'])) return 'longRunning';
  const packages = recordOf(await json(path.join(root, 'composer.lock')))['packages'];
  const framework = Array.isArray(packages)
    ? packages.map(recordOf).find((entry) => entry['name'] === 'laravel/framework')
    : undefined;
  const version = framework?.['version'];
  const major = /^v?(\d+)\./.exec(typeof version === 'string' ? version : '')?.[1];
  return major !== undefined && Number(major) < 10 ? 'laravelVersion' : null;
}

import path from 'node:path';

import type { CaptureMode } from '@suite/contracts';

import type { CoreServices } from '#core/services';
import { verifiedCapturePhp, type CapturePhp } from './install';

// Whether a site's PHP starts with the hook (capture and snapshot design §4.3, §4.5, WP 13.20c): only while its capture
// is `full`. The capture service (WP 13.20d) keeps each site's mode and registers it here; until it does, every site
// is `http` and nothing is hooked. A hook names the verified PHP files and the site's spool folder.

export interface CaptureHook extends CapturePhp {
  /** <dataDir>/capture/sites/<siteId>/spool: SUITE_CAPTURE_DIR. */
  spoolDir: string;
}

export type CaptureModeOf = (siteId: string) => CaptureMode | Promise<CaptureMode>;

const modes = new WeakMap<CoreServices, CaptureModeOf>();

/** The capture service's own record of each site's mode (WP 13.20d). */
export function useCaptureModes(core: CoreServices, modeOf: CaptureModeOf): void {
  modes.set(core, modeOf);
}

/** A site id as a folder name: the record's own, which never holds a separator. */
const SITE_ID = /^[A-Za-z0-9_-]{1,64}$/;

export const captureSiteDir = (dataDir: string, siteId: string): string =>
  path.join(dataDir, 'capture', 'sites', siteId);

/** The hook for a site's PHP processes, or null: its capture isn't `full`, or the hook's files can't be trusted. */
export async function captureHookFor(core: CoreServices, siteId: string): Promise<CaptureHook | null> {
  const modeOf = modes.get(core);
  if (modeOf === undefined || !SITE_ID.test(siteId) || (await modeOf(siteId)) !== 'full') return null;
  const php = await verifiedCapturePhp(core.paths.dataDir);
  return php === null
    ? null
    : { ...php, spoolDir: path.join(captureSiteDir(core.paths.dataDir, siteId), 'spool') };
}

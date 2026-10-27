import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { captureHookFor, useCaptureModes } from '#core/capture/php/hook';
import { capturePhpDir, installCapturePhp } from '#core/capture/php/install';
import type { CoreServices } from '#core/services';

// Capture and snapshot design §4.5 (WP 13.20c): a site's PHP gets the hook only while its capture is `full`. Until the
// capture service (WP 13.20d) registers each site's mode, no site is hooked.

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function core(): CoreServices {
  const dataDir = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-capture-for-')));
  roots.push(dataDir);
  return { paths: { dataDir } } as unknown as CoreServices;
}

describe('captureHookFor', () => {
  it('hooks nothing until the capture service says which sites are full', async () => {
    expect(await captureHookFor(core(), 'site-1')).toBeNull();
  });

  it('hooks a full site with the verified files and its own spool folder, and nothing else', async () => {
    const services = core();
    const dataDir = services.paths.dataDir;
    await installCapturePhp(dataDir);
    useCaptureModes(services, (siteId) => (siteId === 'site-1' ? 'full' : 'http'));
    expect(await captureHookFor(services, 'site-1')).toEqual({
      prepend: path.join(capturePhpDir(dataDir), 'prepend.php'),
      iniDir: path.join(capturePhpDir(dataDir), 'ini'),
      spoolDir: path.join(dataDir, 'capture', 'sites', 'site-1', 'spool'),
    });
    expect(await captureHookFor(services, 'site-2')).toBeNull();
    // A site id is a folder name: one that would leave the capture folder is never one.
    useCaptureModes(services, () => 'full');
    expect(await captureHookFor(services, '../../etc')).toBeNull();
  });
});

import { copyFileSync } from 'node:fs';
import path from 'node:path';

import { expect, test, type ElectronApplication, type Page } from '@playwright/test';

import { freshDataDir, removeDataDir } from '../fixtures/data-dir';
import {
  packCsvDriver,
  startDriverRegistry,
  type DriverRegistry,
  type PackedDriver,
} from '../fixtures/driver-registry';
import { pagesFor } from '../pages';
import {
  closeApp,
  launchWith,
  recordedMessageBoxes,
  stubFileDialogs,
  stubMessageBoxes,
  userFolder,
} from './helpers';

// WP 5.2 PR 8 (plan §6 PR 8): the plugin manager end to end, through Settings → Drivers, against a fake driver
// registry on loopback that lists csv-files 0.1.0, then 0.1.0 and 0.2.0 (e2e/fixtures/driver-registry.ts), each
// packed with `driver:pack` (Go isn't needed; the Go sample's run is a maintainer's manual step). The test build is
// given the fake registry's key and artifact origin, which main passes to the core only in a test build that isn't
// packaged (review of #506), so this spec never runs against a packaged app. Main's trust prompt is answered by
// stubMessageBoxes and read back with recordedMessageBoxes.

test.skip(
  process.env['E2E_PACKAGED'] === '1',
  'A packaged app never takes the test registry (review of #506).',
);
test.describe.configure({ mode: 'serial' });

const VERSIONS = ['0.1.0', '0.2.0'] as const;

let registry: DriverRegistry;
let dataDir: string;
let app: ElectronApplication;
let page: Page;
const packed: Record<string, PackedDriver> = {};
const artifactPath = (version: string) => registry.artifactPath(version);
/** The packed drivers of these versions, for a list that offers only them. */
const only = (...versions: (typeof VERSIONS)[number][]) =>
  Object.fromEntries(versions.map((version) => [version, packed[version]!]));
/** A driver installed at `version`, with no unavailable or revoked line under it. */
async function expectInstalled(version: string): Promise<void> {
  await page.getByTestId('plugins.tab.installed').click();
  await expect(row('.version')).toContainText(version);
  await expect(row('.status')).toHaveCount(0);
}

const row = (suffix = '') => page.getByTestId(`plugins.row.csv-files${suffix}`);
const archiveRequests = () => registry.requests.filter((r) => r.path.endsWith('.suitedriver'));

/** The fake registry's key and artifact origin, which a test build that isn't packaged hands its core. */
const testRegistryEnv = () => ({
  SUITE_TEST_REGISTRY_KEY: registry.publicKey,
  SUITE_TEST_ARTIFACT_ORIGIN: registry.origin,
});

async function openDrivers(): Promise<void> {
  const { settings } = pagesFor(page);
  await settings.open();
  await settings.section('drivers');
}

test.beforeAll(async () => {
  registry = await startDriverRegistry();
  for (const version of VERSIONS) {
    packed[version] = await packCsvDriver(version);
    registry.serve(artifactPath(version), packed[version].bytes);
  }
  // Install takes a driver's newest listed version (there's no version picker), so the list starts with 0.1.0 alone;
  // the update test lists 0.2.0 too.
  registry.publish(only('0.1.0'));
  dataDir = freshDataDir();
  ({ app, page } = await launchWith(dataDir, { env: testRegistryEnv() }));
  await stubMessageBoxes(app, { response: 0 });
  await openDrivers();
  await page.getByTestId('plugins.registryUrl').fill(registry.url);
  await page.getByTestId('plugins.registryUrl').press('Enter');
});

test.afterAll(async () => {
  await closeApp(app);
  await registry.close();
  removeDataDir(dataDir);
});

test(
  'Drivers lists the registry’s CSV driver, fetched once from the registry',
  { tag: ['@PLUG-1', '@PLUG-7'] },
  async () => {
    await page.getByTestId('plugins.checkNow').click();
    await page.getByTestId('plugins.tab.available').click();
    await expect(row('.name')).toContainText('CSV files');
    expect(registry.requests.filter((r) => r.path.endsWith('registry.json')).length).toBeGreaterThanOrEqual(
      1,
    );
    expect(archiveRequests()).toEqual([]);
  },
);

test('declining the trust prompt cancels, and nothing is downloaded', { tag: ['@PLUG-3'] }, async () => {
  await stubMessageBoxes(app, { response: 1 });
  await row('.install').click();
  await expect(page.getByTestId('plugins.declined')).toBeVisible();
  expect(archiveRequests()).toEqual([]);
  // A decline holds until restart (askOnce): a later install asks nothing until then. Restart for the next tests.
  await closeApp(app);
  ({ app, page } = await launchWith(dataDir, { env: testRegistryEnv(), welcome: false }));
  await stubMessageBoxes(app, { response: 0 });
  await openDrivers();
});

test(
  'a tampered archive shows the checksum error, and the driver isn’t installed',
  { tag: ['@PLUG-2'] },
  async () => {
    const bad = Buffer.from(packed['0.1.0']!.bytes);
    bad[bad.length - 30] = (bad[bad.length - 30] ?? 0) ^ 0xff;
    registry.serve(artifactPath('0.1.0'), bad);
    await page.getByTestId('plugins.tab.available').click();
    await row('.install').click();
    await expect(page.getByTestId('plugins.progress')).toContainText(/checksum/i);
    await page.getByTestId('plugins.tab.installed').click();
    await expect(row()).toHaveCount(0);
    registry.serve(artifactPath('0.1.0'), packed['0.1.0']!.bytes);
  },
);

test(
  'installing 0.1.0 shows main’s trust prompt, and the driver is installed',
  { tag: ['@PLUG-2', '@PLUG-3'] },
  async () => {
    await page.getByTestId('plugins.tab.available').click();
    await row('.install').click();
    await expectInstalled('0.1.0');
    const [box] = (await recordedMessageBoxes(app)).slice(-1);
    expect(box).toMatchObject({
      type: 'warning',
      title: 'Install this driver?',
      buttons: ['Install', 'Cancel'],
    });
    expect(box?.detail).toContain('Installing a driver means trusting it with your account.');
    expect(box?.detail).toContain('Publisher: "The Octocat" (github.com/octocat)');
  },
);

test(
  'updating to 0.2.0 asks nothing new, rolling back returns to 0.1.0, and uninstall removes it',
  { tag: ['@PLUG-4'] },
  async () => {
    const boxes = (await recordedMessageBoxes(app)).length;
    registry.publish(packed);
    await page.getByTestId('plugins.checkNow').click();
    await row('.update').click();
    await expect(row('.version')).toContainText('0.2.0');
    expect((await recordedMessageBoxes(app)).length).toBe(boxes);
    await row('.rollback').click();
    await page.getByTestId('shell.dialog.confirm').click();
    await expect(row('.version')).toContainText('0.1.0');
    await row('.uninstall').click();
    await page.getByTestId('shell.dialog.confirm').click();
    await expect(row()).toHaveCount(0);
  },
);

test('a list that revokes the installed version lists it revoked', { tag: ['@PLUG-5'] }, async () => {
  // The list offers 0.1.0 and 0.2.0 now: Install takes 0.2.0, and the list then revokes it.
  await page.getByTestId('plugins.tab.available').click();
  await row('.install').click();
  await expectInstalled('0.2.0');
  registry.publish(packed, ['0.2.0']);
  await page.getByTestId('plugins.checkNow').click();
  await expect(row('.status')).toContainText(/revoked/i);
  await row('.uninstall').click();
  await page.getByTestId('shell.dialog.confirm').click();
  await expect(row()).toHaveCount(0);
  registry.publish(packed);
});

test('a .suitedriver file installs offline, from an unknown publisher', { tag: ['@PLUG-6'] }, async () => {
  await registry.close();
  const stranger = await packCsvDriver('0.1.0', 'a stranger’s build');
  // Picked from a folder of the user's: packCsvDriver's stage is a <tmp>/suite-* folder, which the core refuses even
  // for a file the user chose, since it is named like an earlier core's temp folder (files/paths.ts, inTempSibling).
  const picked = path.join(userFolder(), path.basename(stranger.file));
  copyFileSync(stranger.file, picked);
  await stubFileDialogs(app, { open: [picked] });
  await page.getByTestId('plugins.installFile').click();
  await expectInstalled('0.1.0');
  const [box] = (await recordedMessageBoxes(app)).slice(-1);
  expect(box?.title).toBe('Install a driver from an unknown publisher?');
  expect(box?.detail).not.toContain('Repository:');
});

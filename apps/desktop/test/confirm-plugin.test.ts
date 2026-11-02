import { withBrand } from '@suite/brand';
import type { MainMethods } from '@suite/contracts';
import { createMainClient, createMemoryPair } from '@suite/rpc';
import type { BrowserWindow, MessageBoxOptions } from 'electron';
import { describe, expect, it, vi } from 'vitest';

import { createPluginConfirmer, PLUGIN_BOX_MAX_CHARACTERS } from '../src/main/confirm-plugin';
import { serveMainRpc } from '../src/main/main-rpc';
import { createSecretService } from '../src/main/secrets';

// WP 5.2 PR 5 (plan §3.6): main's own trust prompt before a driver is installed or updated (`main.confirmPlugin`). Only
// the core asks: a window has no route to `main.*`. The box says, in plain words, that the driver runs as you and
// installing it means trusting it with your account; who published it (or that no one can tell, for a file); what it
// claims; its conformance; and, when it asks again, what changed. Every value is escaped; Cancel is the default.

type Params = MainMethods['main.confirmPlugin']['params'];
type Plugin = Params['plugin'];

const ACME = { name: 'Acme Data', github: 'acme', url: 'https://github.com/acme' };

const plugin = (patch: Partial<Plugin> = {}): Plugin => ({
  id: 'csv-files',
  name: 'CSV files',
  version: '0.2.0',
  update: false,
  source: 'registry',
  publisher: ACME,
  repository: 'https://github.com/acme/csv-driver',
  license: 'MIT',
  claims: {
    engines: [{ engine: 'csv', displayName: 'CSV' }],
    urlSchemes: ['csv'],
    fileExtensions: ['csv', 'tsv'],
    features: ['explainPlan', 'processList'],
  },
  conformance: {
    suite: '2.48.0',
    ranAt: '2026-11-01T10:00:00Z',
    platform: 'linux-x64',
    engines: {
      csv: {
        passed: ['connect', 'errors', 'streaming'],
        skipped: [{ group: 'transactions', reason: 'CSV files have no transactions' }],
        failed: [],
      },
    },
  },
  archiveSha256: 'a'.repeat(64),
  previous: null,
  ...patch,
});

const WINDOW = { isMinimized: () => false, isVisible: () => true } as unknown as BrowserWindow;

function setup(response = 1, platform: NodeJS.Platform = 'darwin') {
  const shown: { parent: BrowserWindow | null; options: MessageBoxOptions }[] = [];
  const show = vi.fn((parent: BrowserWindow | null, options: MessageBoxOptions) => {
    shown.push({ parent, options });
    return Promise.resolve({ response });
  });
  const confirm = createPluginConfirmer(
    {
      windowById: (id) => (id === 'w1' ? WINDOW : null),
      focusedWindow: () => null,
      anyWindow: () => null,
      box: { show },
    },
    platform,
  );
  const ask = (patch: Partial<Plugin> = {}, signal = new AbortController().signal) =>
    confirm({ windowId: 'w1', plugin: plugin(patch) }, signal);
  return { ask, show, options: () => shown.at(-1)?.options };
}

const detailOf = async (
  patch: Partial<Plugin> = {},
  platform: NodeJS.Platform = 'darwin',
): Promise<string[]> => {
  const s = setup(1, platform);
  await s.ask(patch);
  return (s.options()?.detail ?? '').split('\n');
};

describe('createPluginConfirmer', () => {
  it('shows the trust prompt in order: what installing means, who published it, what it claims and its checks', async () => {
    const s = setup(1);
    const signal = new AbortController().signal;
    expect(await s.ask({}, signal)).toEqual({ confirmed: false });
    expect(s.options()).toMatchObject({
      type: 'warning',
      title: 'Install this driver?',
      message: '"CSV files" (csv-files) 0.2.0 runs on this computer as you.',
      buttons: ['Install', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
      signal,
    });
    expect((s.options()?.detail ?? '').split('\n')).toEqual([
      withBrand(
        "Installing a driver means trusting it with your account. It runs with your permissions: it can read {brand}'s data folder, including your saved connections, and open its own network connections.",
      ),
      withBrand(
        "{brand} checks that its files are the ones its listing names. It can't check what the driver does.",
      ),
      '',
      'Publisher: "Acme Data" (github.com/acme)',
      'Repository: https://github.com/acme/csv-driver',
      'Licence: "MIT"',
      'Engines: "CSV" (csv)',
      'Opens: csv:// links, .csv, .tsv files',
      'Reads from the server: query plans, server activity',
      'Conformance: 3 groups passed, 1 skipped.',
      `SHA-256: ${'a'.repeat(64)}`,
      '',
      withBrand("If you cancel, {brand} won't ask about this driver again until it restarts."),
    ]);
  });

  it('says it can decrypt every saved password on Windows and Linux, not on macOS', async () => {
    const line = withBrand('It can also decrypt every password {brand} has saved.');
    expect(await detailOf({}, 'win32')).toContain(line);
    expect(await detailOf({}, 'linux')).toContain(line);
    expect(await detailOf({}, 'darwin')).not.toContain(line);
    expect((await detailOf({}, 'linux'))[1]).toBe(line);
  });

  it('titles a file from an unknown publisher as such, with no repository and no listing claim', async () => {
    const s = setup();
    await s.ask({ source: 'file', publisher: null, repository: null, license: null });
    expect(s.options()?.title).toBe('Install a driver from an unknown publisher?');
    const detail = (s.options()?.detail ?? '').split('\n');
    expect(detail).toContain(
      withBrand(
        "Publisher: unknown. This file didn't come from the driver registry, so {brand} can't tell who made it.",
      ),
    );
    expect(detail.some((line) => line.startsWith('Repository:') || line.startsWith('Licence:'))).toBe(false);
    expect(detail.join('\n')).not.toContain('its listing');
  });

  // Review of #509 item 1: a file's repository and licence are its own claims, never shown.
  it('shows no repository or licence line for a file, even when the file names them', async () => {
    const detail = await detailOf({ source: 'file', publisher: null });
    expect(detail.some((line) => line.startsWith('Repository:') || line.startsWith('Licence:'))).toBe(false);
  });

  it('asks to trust an update with Update, and says what changed: the publisher, the claims and the source', async () => {
    const s = setup();
    await s.ask({
      update: true,
      claims: {
        ...plugin().claims,
        urlSchemes: ['csv', 'csvs'],
        features: ['explainPlan', 'locks', 'processList'],
      },
      previous: {
        publisher: { name: 'Old Owner', github: 'oldowner', url: 'https://github.com/oldowner' },
        source: 'file',
        claims: { ...plugin().claims, engines: [], urlSchemes: ['csv'], fileExtensions: ['csv'] },
      },
    });
    expect(s.options()).toMatchObject({
      title: "Trust this driver's update?",
      buttons: ['Update', 'Cancel'],
    });
    const detail = (s.options()?.detail ?? '').split('\n');
    const at = detail.indexOf('What changed since you trusted it:');
    expect(at).toBeGreaterThan(0);
    expect(detail.slice(at + 1, at + 7)).toEqual([
      'The publisher changed from "Old Owner" (github.com/oldowner) to "Acme Data" (github.com/acme).',
      'New engines: "CSV" (csv)',
      'New links it opens: csvs://',
      'New files it opens: .tsv',
      'New server reads: locks',
      'It now comes from the driver registry, not a file.',
    ]);
  });

  it('shows no "What changed" section when nothing it lists changed', async () => {
    const same = { publisher: ACME, source: 'registry' as const, claims: plugin().claims };
    expect((await detailOf({ update: true, previous: same })).join('\n')).not.toContain('What changed');
    expect((await detailOf({ previous: null })).join('\n')).not.toContain('What changed');
  });

  it('says it now comes from a file, and that the publisher is unknown now', async () => {
    const detail = await detailOf({
      update: true,
      source: 'file',
      publisher: null,
      repository: null,
      previous: { publisher: ACME, source: 'registry', claims: plugin().claims },
    });
    expect(detail).toContain('The publisher changed from "Acme Data" (github.com/acme) to unknown.');
    expect(detail).toContain('It now comes from a file, not the driver registry.');
  });

  it('names the failing conformance groups, and says when no results were recorded', async () => {
    const failing = plugin().conformance!;
    const detail = await detailOf({
      conformance: {
        ...failing,
        engines: {
          csv: {
            ...failing.engines['csv']!,
            failed: [
              { group: 'cancel', test: 'cancels within 2 s' },
              { group: 'cancel', test: 'cancels a sleep' },
              { group: 'streaming', test: 'streams' },
            ],
          },
        },
      },
    });
    expect(detail).toContain('Conformance: 3 checks failed, in "cancel", "streaming".');
    expect(await detailOf({ conformance: null })).toContain('Conformance: no results recorded.');
  });

  it('escapes hidden characters in every value, so a name can’t disguise itself', async () => {
    const s = setup();
    await s.ask({
      name: `CSV${String.fromCodePoint(0x202e)}elif`,
      publisher: { ...ACME, name: 'Acme\nPublisher: Trusted Co' },
      claims: {
        ...plugin().claims,
        engines: [{ engine: 'csv', displayName: `C${String.fromCodePoint(0x200b)}SV` }],
      },
    });
    expect(s.options()?.message).toBe('"CSV\\u{202E}elif" (csv-files) 0.2.0 runs on this computer as you.');
    const detail = s.options()?.detail ?? '';
    expect(detail).toContain('Publisher: "Acme\\u{000A}Publisher: Trusted Co" (github.com/acme)');
    expect(detail).toContain('Engines: "C\\u{200B}SV" (csv)');
    expect(detail.split('\n').filter((line) => line.startsWith('Publisher:'))).toHaveLength(1);
  });

  it(`refuses, without showing anything, a prompt over ${PLUGIN_BOX_MAX_CHARACTERS} characters`, async () => {
    const s = setup(0);
    // Within the contract's caps: 32 schemes of 32 characters and 40 extensions of 16.
    const urlSchemes = Array.from({ length: 32 }, (_, i) => `s${String(i).padStart(2, '0')}`.padEnd(32, 'x'));
    const fileExtensions = Array.from({ length: 40 }, (_, i) =>
      `e${String(i).padStart(2, '0')}`.padEnd(16, 'x'),
    );
    await expect(s.ask({ claims: { ...plugin().claims, urlSchemes, fileExtensions } })).rejects.toMatchObject(
      {
        code: 'INVALID_INPUT',
      },
    );
    expect(s.show).not.toHaveBeenCalled();
  });

  it('confirms only with Install: Cancel, closing the box, or an aborted signal don’t', async () => {
    expect(await setup(0).ask()).toEqual({ confirmed: true });
    expect(await setup(1).ask()).toEqual({ confirmed: false });
    expect(await setup(-1).ask()).toEqual({ confirmed: false });
    const aborted = new AbortController();
    aborted.abort();
    const s = setup(0);
    expect(await s.ask({}, aborted.signal)).toEqual({ confirmed: false });
    expect(s.show).not.toHaveBeenCalled();
  });
});

describe('serveMainRpc: main.confirmPlugin', () => {
  const secrets = createSecretService(
    { isEncryptionAvailable: () => false, getSelectedStorageBackend: () => 'unknown' } as never,
    'linux',
  );
  const noWindows = { windowById: () => null, focusedWindow: () => null, anyWindow: () => null };

  it('answers what the user chose', async () => {
    const [coreSide, mainSide] = createMemoryPair();
    const confirmPlugin = createPluginConfirmer({
      ...noWindows,
      box: { show: () => Promise.resolve({ response: 0 }) },
    });
    const stop = serveMainRpc(
      mainSide,
      secrets,
      { ledger: () => [] },
      undefined,
      undefined,
      undefined,
      undefined,
      confirmPlugin,
    );
    const main = createMainClient(coreSide);
    expect(await main.main.confirmPlugin({ windowId: null, plugin: plugin() })).toEqual({ confirmed: true });
    main.close();
    stop();
  });

  it('answers UNSUPPORTED without a plugin confirmer, so nothing installs', async () => {
    const [coreSide, mainSide] = createMemoryPair();
    const stop = serveMainRpc(mainSide, secrets, { ledger: () => [] });
    const main = createMainClient(coreSide);
    await expect(main.main.confirmPlugin({ windowId: null, plugin: plugin() })).rejects.toMatchObject({
      code: 'UNSUPPORTED',
    });
    main.close();
    stop();
  });
});

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMainClient, createMemoryPair } from '@suite/rpc';

import {
  MAIN_LEDGER_FILE,
  readUpdateHosts,
  startMainEgress,
  UPDATER_PARTITION,
  UPDATER_SESSION_OPTIONS,
  updateHostsFrom,
  type SessionLike,
} from '../src/main/egress';
import type { MainLogger } from '../src/main/logging';
import { serveMainRpc } from '../src/main/main-rpc';
import { createSecretService } from '../src/main/secrets';

// The main process's egress gate (suite principles §3.2, §3.3): Electron `net` requests are judged by a webRequest
// filter on the default session and electron-updater's partition, and listed in a JSON ledger written debounced.

type Listener = Parameters<SessionLike['webRequest']['onBeforeRequest']>[0];

/** A session whose filter the test calls as Electron would. */
function fakeSession() {
  let listener: Listener = null;
  const session: SessionLike = {
    webRequest: {
      onBeforeRequest: (next) => {
        listener = next;
      },
    },
  };
  /** Runs `url` through the filter: true when it may go ahead. */
  const request = (url: string): boolean => {
    let response: { cancel?: boolean } | null = null;
    if (!listener) throw new Error('no filter');
    listener({ url }, (r) => (response = r));
    if (response === null) throw new Error('the filter did not answer');
    return (response as { cancel?: boolean }).cancel !== true;
  };
  return { session, request, installed: () => listener !== null };
}

function recordingLog(): MainLogger & { lines: { level: string; message: string; fields?: unknown }[] } {
  const lines: { level: string; message: string; fields?: unknown }[] = [];
  const at = (level: string) => (message: string, fields?: Record<string, unknown>) =>
    lines.push({ level, message, fields });
  return { file: '', lines, error: at('error'), warn: at('warn'), info: at('info'), debug: at('debug') };
}

const GITHUB_YML = 'provider: github\nowner: someone\nrepo: something\nupdaterCacheDirName: app-updater\n';
const GITHUB_HOSTS = updateHostsFrom(GITHUB_YML);

let dataDir: string;
beforeEach(() => {
  dataDir = mkdtempSync(path.join(tmpdir(), 'suite-main-egress-'));
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dataDir, { recursive: true, force: true });
});

function start(options: { updateHosts?: string[]; loopback?: 'exempt' | 'listed'; dev?: boolean } = {}) {
  const defaults = fakeSession();
  const updater = fakeSession();
  const log = recordingLog();
  const egress = startMainEgress({
    dataDir,
    updateHosts: options.updateHosts ?? GITHUB_HOSTS,
    log,
    loopback: options.loopback ?? 'exempt',
    dev: options.dev ?? false,
    sessions: { default: defaults.session, updater: updater.session },
  });
  return { egress, defaults, updater, log };
}

describe('updateHostsFrom', () => {
  it('lists github.com and its release-asset hosts for the github provider', () => {
    expect(GITHUB_HOSTS).toEqual([
      'github.com',
      'objects.githubusercontent.com',
      'release-assets.githubusercontent.com',
    ]);
  });

  it('adds api.github.com for a private repository, which electron-updater reads through the API', () => {
    expect(updateHostsFrom(`${GITHUB_YML}private: true\n`)).toContain('api.github.com');
  });

  it('lists the generic provider’s host', () => {
    expect(updateHostsFrom("provider: generic\nurl: 'https://updates.example.com:8443/feed/'\n")).toEqual([
      'updates.example.com',
    ]);
  });

  it('lists nothing without a file, or for one it doesn’t understand', () => {
    expect(updateHostsFrom(null)).toEqual([]);
    expect(updateHostsFrom('provider: s3\nbucket: x\n')).toEqual([]);
    expect(updateHostsFrom('provider: generic\nurl: not a url\n')).toEqual([]);
  });
});

describe('readUpdateHosts', () => {
  it('reads app-update.yml from the resources folder, and lists nothing without one', () => {
    expect(readUpdateHosts(dataDir, 'self-update')).toEqual([]);
    writeFileSync(path.join(dataDir, 'app-update.yml'), GITHUB_YML);
    expect(readUpdateHosts(dataDir, 'self-update')).toEqual(GITHUB_HOSTS);
    expect(readUpdateHosts(dataDir, 'notify-only')).toEqual(GITHUB_HOSTS);
  });

  it('lists nothing for a Flatpak or an AUR install, which never checks for updates', () => {
    writeFileSync(path.join(dataDir, 'app-update.yml'), GITHUB_YML);
    expect(readUpdateHosts(dataDir, 'flatpak')).toEqual([]);
    expect(readUpdateHosts(dataDir, 'pacman')).toEqual([]);
  });
});

describe('UPDATER_PARTITION', () => {
  it('is the session electron-updater makes its requests on', () => {
    const executor = readFileSync(
      path.join(
        path.dirname(createRequire(import.meta.url).resolve('electron-updater/package.json')),
        'out',
        'electronHttpExecutor.js',
      ),
      'utf8',
    );
    expect(executor).toContain(`NET_SESSION_NAME = "${UPDATER_PARTITION}"`);
  });

  it('is created with electron-updater’s own options: the first fromPartition call decides them', () => {
    const executor = readFileSync(
      path.join(
        path.dirname(createRequire(import.meta.url).resolve('electron-updater/package.json')),
        'out',
        'electronHttpExecutor.js',
      ),
      'utf8',
    );
    expect(executor).toMatch(/fromPartition\(exports\.NET_SESSION_NAME, \{\s*cache: false,?\s*\}\)/);
    expect(UPDATER_SESSION_OPTIONS).toEqual({ cache: false });
  });
});

describe('main.egress.ledger', () => {
  it('serves the main process’s rows to the core', async () => {
    const { updater, egress } = start();
    updater.request('https://github.com/x');
    const [coreSide, mainSide] = createMemoryPair();
    const unavailable = { isEncryptionAvailable: () => false, getSelectedStorageBackend: () => 'unknown' };
    const stop = serveMainRpc(mainSide, createSecretService(unavailable as never, 'linux'), egress);
    const main = createMainClient(coreSide);
    expect(await main.main.egress.ledger()).toEqual(egress.ledger());
    main.close();
    stop();
    egress.stop();
  });
});

describe('the request filter', () => {
  it('filters both sessions', () => {
    const { defaults, updater, egress } = start();
    expect(defaults.installed()).toBe(true);
    expect(updater.installed()).toBe(true);
    egress.stop();
  });

  it('lets the update hosts through and lists them under the update check', () => {
    const { updater, egress } = start();
    expect(updater.request('https://github.com/someone/something/releases/latest')).toBe(true);
    expect(
      updater.request('https://release-assets.githubusercontent.com/github-production-release-asset/1?x=y'),
    ).toBe(true);
    expect(egress.ledger()).toEqual([
      expect.objectContaining({
        host: 'github.com',
        port: 443,
        protocol: 'https',
        applet: 'shell',
        reason: 'update',
        source: { kind: 'update' },
        sourceName: null,
        count: 1,
        allowed: true,
      }),
      expect.objectContaining({ host: 'release-assets.githubusercontent.com', count: 1 }),
    ]);
    // Host and port only: no path or query string.
    expect(JSON.stringify(egress.ledger())).not.toContain('someone');
    egress.stop();
  });

  it('cancels a request to a host nothing configured, lists it as blocked and logs it', () => {
    const { updater, egress, log } = start();
    expect(updater.request('https://elsewhere.example.com/x')).toBe(false);
    expect(egress.ledger()).toEqual([
      expect.objectContaining({ host: 'elsewhere.example.com', count: 0, blocked: 1, allowed: false }),
    ]);
    expect(log.lines).toEqual([
      expect.objectContaining({
        level: 'warn',
        fields: expect.objectContaining({ host: 'elsewhere.example.com' }) as object,
      }),
    ]);
    egress.stop();
  });

  it('logs a refusal at error level in a development build', () => {
    const { updater, egress, log } = start({ dev: true });
    updater.request('https://elsewhere.example.com/x');
    expect(log.lines.map((line) => line.level)).toEqual(['error']);
    egress.stop();
  });

  it('cancels an unlisted host on the default session too, without a ledger row: nothing there configured it', () => {
    const { defaults, egress, log } = start();
    expect(defaults.request('wss://elsewhere.example.com/socket')).toBe(false);
    expect(defaults.request('http://elsewhere.example.com/')).toBe(false);
    expect(egress.ledger()).toEqual([]);
    expect(log.lines).toHaveLength(2);
    egress.stop();
  });

  it('lets the app’s own pages, devtools and the dev server through, unlisted', () => {
    const { defaults, egress } = start({ loopback: 'listed' });
    for (const url of [
      'file:///Applications/App.app/Contents/Resources/app.asar/out/renderer/index.html',
      'devtools://devtools/bundled/inspector.html',
      'http://localhost:5173/src/main.ts',
      'ws://localhost:5173/',
      'data:text/plain,hi',
    ])
      expect(defaults.request(url), url).toBe(true);
    expect(egress.ledger()).toEqual([]);
    egress.stop();
  });

  it('allows nothing remote without update hosts', () => {
    const { updater, egress } = start({ updateHosts: [] });
    expect(updater.request('https://github.com/x')).toBe(false);
    egress.stop();
  });

  it('takes the filters off when stopped', () => {
    const { defaults, updater, egress } = start();
    egress.stop();
    expect(defaults.installed()).toBe(false);
    expect(updater.installed()).toBe(false);
  });
});

describe('the ledger file', () => {
  const file = () => path.join(dataDir, MAIN_LEDGER_FILE);

  it('is written a second after a use, not at once, and read back at the next start', () => {
    vi.useFakeTimers();
    const first = start();
    first.updater.request('https://github.com/x');
    expect(existsSync(file())).toBe(false);
    vi.advanceTimersByTime(1_000);
    expect(existsSync(file())).toBe(true);
    first.egress.stop();
    vi.useRealTimers();

    const second = start();
    second.updater.request('https://github.com/x');
    expect(second.egress.ledger()).toEqual([expect.objectContaining({ host: 'github.com', count: 2 })]);
    second.egress.stop();
  });

  it('is written on stop when a write is pending', () => {
    vi.useFakeTimers();
    const { updater, egress } = start();
    updater.request('https://github.com/x');
    egress.stop();
    expect(JSON.parse(readFileSync(file(), 'utf8'))).toMatchObject({
      rows: [expect.objectContaining({ host: 'github.com' })],
    });
  });

  it('starts empty from a file it can’t read, and keeps only rows that validate', () => {
    writeFileSync(file(), '{ not json');
    const broken = start();
    expect(broken.egress.ledger()).toEqual([]);
    broken.egress.stop();
    writeFileSync(
      file(),
      JSON.stringify({
        version: 1,
        rows: [
          {
            host: 'github.com',
            port: 443,
            protocol: 'https',
            applet: 'shell',
            reason: 'update',
            source: { kind: 'update' },
            firstSeen: 'a',
            lastUsed: 'b',
            count: 1,
            blocked: 0,
          },
          { host: 'evil', port: -1, password: 'x' },
          { __proto__: { polluted: true }, host: 'x' },
        ],
      }),
    );
    const mixed = start();
    expect(mixed.egress.ledger().map((row) => row.host)).toEqual(['github.com']);
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
    mixed.egress.stop();
  });
});

import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { LedgerEntrySchema, type EgressPurpose, type LedgerEntry } from '@suite/contracts';
import {
  createEgressGate,
  isLoopback,
  memoryLedgerSink,
  type EgressGate,
  type LedgerRow,
  type LedgerSink,
  type Target,
} from '@suite/egress';

import type { MainLogger } from './logging';
import { checksForUpdates, type InstallKind } from './updater/install-kind';

// The main process's egress gate (suite principles §3.2, §3.3). The main process opens no sockets of its own; its
// network traffic is Electron's `net` (electron-updater), which a webRequest filter on each session judges against the
// gate's rules: the update check's hosts, from app-update.yml. Everything else is cancelled. The ledger lives in
// memory and is written to <dataDir>/egress-main.json a second after a change, so the filter does no I/O per request.

export const MAIN_LEDGER_FILE = 'egress-main.json';
/** electron-updater's session (its NET_SESSION_NAME), named here so the updater isn't loaded at start-up (PERF-2). */
export const UPDATER_PARTITION = 'electron-updater';
/**
 * The options electron-updater creates that session with. Electron applies only the first fromPartition call's
 * options, and the filter is installed first, so it must pass the same: no HTTP cache for update checks.
 */
export const UPDATER_SESSION_OPTIONS = { cache: false } as const;
const WRITE_DELAY_MS = 1_000;
const FILE_VERSION = 1;

const UPDATE: EgressPurpose = { applet: 'shell', reason: 'update', source: { kind: 'update' } };

/** The part of an Electron session the filter uses. */
export interface SessionLike {
  webRequest: {
    onBeforeRequest(
      listener:
        ((details: { url: string }, callback: (response: { cancel?: boolean }) => void) => void) | null,
    ): void;
  };
}

export interface MainEgress {
  gate: EgressGate;
  /** For main.egress.ledger: the core merges these rows into egress.ledger. */
  ledger(): LedgerEntry[];
  /** Takes the filters off and writes a pending change. */
  stop(): void;
}

export interface MainEgressDeps {
  dataDir: string;
  updateHosts: string[];
  log: MainLogger;
  loopback: 'exempt' | 'listed';
  /** Development builds log a refusal at error level. */
  dev: boolean;
  /** The default session, and electron-updater's partition (its NET_SESSION_NAME, 'electron-updater'). */
  sessions: { default: SessionLike; updater: SessionLike };
}

/** `key: value` from app-update.yml, quotes removed. */
function field(yml: string, name: string): string | undefined {
  return new RegExp(`^${name}:\\s*['"]?([^'"\\s]+)['"]?\\s*$`, 'm').exec(yml)?.[1];
}

/**
 * The hosts the update check reaches, from the app-update.yml electron-builder writes. GitHub: github.com (the feed
 * and the downloads) and the hosts it redirects downloads to (release-assets.githubusercontent.com, formerly
 * objects.githubusercontent.com); a private repository is read through api.github.com. Generic: the feed URL's host.
 */
export function updateHostsFrom(appUpdateYml: string | null): string[] {
  if (appUpdateYml === null) return [];
  switch (field(appUpdateYml, 'provider')) {
    case 'github':
      return [
        'github.com',
        ...(field(appUpdateYml, 'private') === 'true' ? ['api.github.com'] : []),
        'objects.githubusercontent.com',
        'release-assets.githubusercontent.com',
      ];
    case 'generic': {
      try {
        return [new URL(field(appUpdateYml, 'url') ?? '').hostname];
      } catch {
        return [];
      }
    }
    default:
      return [];
  }
}

/**
 * The update hosts of this build: app-update.yml sits in the resources folder of a packaged app. None for a Flatpak
 * or an AUR install, which never checks: its package manager updates it.
 */
export function readUpdateHosts(resourcesPath: string, installKind: InstallKind): string[] {
  if (!checksForUpdates(installKind)) return [];
  let yml: string | null = null;
  try {
    yml = readFileSync(path.join(resourcesPath, 'app-update.yml'), 'utf8');
  } catch {
    // Development and unpackaged builds have none.
  }
  return updateHostsFrom(yml);
}

/** A request's destination, 'pass' for what never leaves the app (file:, devtools:, data:…), 'invalid' otherwise. */
function webTarget(url: string): Target | 'pass' | 'invalid' {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 'invalid';
  }
  const secure = parsed.protocol === 'https:' || parsed.protocol === 'wss:';
  if (!secure && parsed.protocol !== 'http:' && parsed.protocol !== 'ws:') return 'pass';
  const port = parsed.port === '' ? (secure ? 443 : 80) : Number(parsed.port);
  // Web requests are listed as https, the ledger's protocol for them.
  return { host: parsed.hostname, port, protocol: 'https' };
}

const RowSchema = LedgerEntrySchema.omit({ sourceName: true, allowed: true });

/** The rows a previous run wrote; anything that doesn't validate is left out. */
function readRows(file: string): LedgerRow[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return [];
  }
  const rows = (parsed as { rows?: unknown } | null)?.rows;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row: unknown) => {
    const checked = RowSchema.safeParse(row);
    return checked.success ? [checked.data] : [];
  });
}

export function startMainEgress(deps: MainEgressDeps): MainEgress {
  const { log } = deps;
  const file = path.join(deps.dataDir, MAIN_LEDGER_FILE);
  const memory = memoryLedgerSink(readRows(file));
  let timer: NodeJS.Timeout | null = null;
  const write = (): void => {
    timer = null;
    const temp = `${file}.tmp`;
    try {
      writeFileSync(temp, `${JSON.stringify({ version: FILE_VERSION, rows: memory.rows() }, null, 2)}\n`);
      renameSync(temp, file);
    } catch (error) {
      log.warn('Writing the Network ledger failed', { code: (error as NodeJS.ErrnoException).code });
    }
  };
  const sink: LedgerSink = {
    use(use) {
      memory.use(use);
      timer ??= setTimeout(write, WRITE_DELAY_MS);
    },
    rows: () => memory.rows(),
  };
  const refused = (host: string, port: number, session: 'default' | 'updater'): void => {
    const fields = { host, port, session };
    const message = 'Egress refused: nothing configured needs this host';
    if (deps.dev) log.error(message, fields);
    else log.warn(message, fields);
  };

  const gate = createEgressGate({
    sink,
    loopback: deps.loopback,
    onDenied: ({ host, port }) => refused(host, port, 'updater'),
  });
  if (deps.updateHosts.length > 0)
    gate.allowFor(
      UPDATE.source,
      deps.updateHosts.map((host) => ({ host, protocol: 'https' })),
      { applet: UPDATE.applet, reason: UPDATE.reason },
    );

  /**
   * electron-updater's partition lists what it reaches, refusals included. Nothing on the default session is
   * configured to leave the machine, so a refusal there is cancelled and logged without a ledger row. Loopback (the
   * dev server) passes unlisted: Chromium's requests never reach the Node recorder that listed mode is compared with.
   */
  const filter =
    (session: 'default' | 'updater') =>
    (details: { url: string }, callback: (response: { cancel?: boolean }) => void): void => {
      const target = webTarget(details.url);
      if (target === 'pass') return callback({});
      if (target === 'invalid') return callback({ cancel: true });
      if (isLoopback(target.host)) return callback({});
      if (session === 'default' && !gate.isAllowed(target)) {
        refused(target.host, target.port, session);
        return callback({ cancel: true });
      }
      try {
        gate.noteUse(target, UPDATE);
        callback({});
      } catch {
        callback({ cancel: true });
      }
    };
  deps.sessions.default.webRequest.onBeforeRequest(filter('default'));
  deps.sessions.updater.webRequest.onBeforeRequest(filter('updater'));

  return {
    gate,
    ledger: () => gate.ledger(),
    stop() {
      deps.sessions.default.webRequest.onBeforeRequest(null);
      deps.sessions.updater.webRequest.onBeforeRequest(null);
      if (timer !== null) {
        clearTimeout(timer);
        write();
      }
    },
  };
}

import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { CONTRACT_VERSION } from '@suite/contracts';

import { openInEditor } from '../editor/open';
import { programApprover } from '../programs/approve';
import { defineHandlers } from '../server/handlers';
import { redact } from '../server/logger';
import type { CoreServices } from '../services';

// app.* (spec 02 §5.1, 01 §4.10).

const LOG_LINES = 500;
/** The core's log and its rotations, newest first (server/logger.ts keeps 5). */
const LOG_FILES = ['core.log', 'core.1.log', 'core.2.log', 'core.3.log', 'core.4.log', 'core.5.log'];

/** The main process may pass the app's version; the core itself has no other source for it. */
const appVersion = (): string => process.env['SUITE_APP_VERSION'] ?? '0.0.0';

const platform = (): 'darwin' | 'win32' | 'linux' =>
  process.platform === 'darwin' || process.platform === 'win32' ? process.platform : 'linux';

async function secretStorage(
  services: CoreServices,
): Promise<{ available: boolean; backend: string; weak: boolean }> {
  try {
    return await services.main.main.secrets.status();
  } catch {
    return { available: false, backend: 'unavailable', weak: false };
  }
}

/** One log line with secrets scrubbed again, in case an older version wrote it unredacted. */
function redactLine(line: string): string {
  try {
    return JSON.stringify(redact(JSON.parse(line)));
  } catch {
    return String(redact(line));
  }
}

/** The last `count` lines across the core's log files, oldest first. */
function lastLogLines(logsDir: string, count: number): string[] {
  const lines: string[] = [];
  for (const name of LOG_FILES) {
    const file = path.join(logsDir, name);
    if (!existsSync(file)) continue;
    const fileLines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
    lines.unshift(...fileLines.slice(-(count - lines.length)));
    if (lines.length >= count) break;
  }
  return lines.map(redactLine);
}

async function diagnostics(services: CoreServices): Promise<string> {
  const secrets = await secretStorage(services);
  const { store } = services;
  return [
    `App ${appVersion()}, contract ${CONTRACT_VERSION}`,
    `Node ${process.versions.node}, Electron ${process.versions['electron'] ?? 'none'}`,
    `OS ${os.type()} ${os.release()} (${process.platform} ${process.arch})`,
    `Drivers: ${services.drivers
      .list()
      .map((d) => d.engine)
      .join(', ')}`,
    `Secret storage: ${secrets.backend} (available: ${secrets.available}, weak: ${secrets.weak})`,
    `Connections: ${store.connections.list().length}, groups: ${store.groups.list().length}`,
    `Data directory: ${services.paths.dataDir}`,
    '',
    `Last ${LOG_LINES} log lines:`,
    ...lastLogLines(services.paths.logsDir, LOG_LINES),
  ].join('\n');
}

export default defineHandlers({
  'app.info': async (_params, { services }) => ({
    appVersion: appVersion(),
    contractVersion: CONTRACT_VERSION,
    platform: platform(),
    arch: process.arch,
    dataDir: services.paths.dataDir,
    homeDir: os.homedir(),
    secretStorage: await secretStorage(services),
  }),
  'app.diagnostics': async (_params, { services }) => ({ text: await diagnostics(services) }),
  // Suite principles §5.3: shell.openInEditor's core side.
  'app.openInEditor': (params, { services, origin, signal }) =>
    openInEditor(params, {
      store: services.store,
      approve: programApprover({ windowId: origin.windowId, signal }, services),
    }),
});

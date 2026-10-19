import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import type { Page } from '@playwright/test';

import { expect, reloadApp, test } from '../fixtures/app';
import { reconnectingCoreClient } from '../fixtures/core-client';
import { pagesFor } from '../pages';
import { postgresConnection, sshPostgresConnection } from '../seed/connections';
import { closeApp, launchWith, openNewWindow, pathPicker } from './helpers';

// The Network ledger (suite principles §3.4, §8 "e2e"): it lists exactly the hosts the run used. The app runs as a test
// build with SUITE_EGRESS_LOOPBACK=listed (the test servers are all on 127.0.0.1, which the ledger otherwise leaves
// out) and SUITE_EGRESS_RECORD, so the main process and the core append every TCP destination they reach to a file.

test.use({ requires: ['postgres', 'ssh'] });

/** Opens a connection from the welcome view, accepting each first-seen host key once. */
async function connect(page: Page, name: string): Promise<void> {
  const { welcome, prompts, explorer } = pagesFor(page);
  await welcome.connect(name);
  for (;;) {
    await expect(prompts.hostKey.or(explorer.connectionName)).toBeVisible({ timeout: 30_000 });
    if (!(await prompts.hostKey.isVisible())) break;
    await prompts.answerHostKey('acceptOnce');
  }
  await explorer.expectConnected(name);
}

/**
 * What the app's processes reached, as host:port, from the recorder's JSON lines. A DNS lookup has no port: it counts
 * on its own only for a host nothing then connected to (a server given as `localhost` is looked up, then connected).
 */
function recorded(file: string): string[] {
  const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
  const destinations = lines.map((line) => JSON.parse(line) as { host: string; port: number | null });
  const connected = new Set(destinations.flatMap((d) => (d.port === null ? [] : [d.host])));
  return [
    ...new Set(
      destinations
        .filter((d) => d.port !== null || !connected.has(d.host))
        .map((d) => `${d.host}:${d.port ?? '*'}`),
    ),
  ].sort();
}

test('the Network ledger lists exactly the hosts the app used, each named after its connection', async ({
  dataDir,
}) => {
  const record = path.join(dataDir, 'egress-destinations.jsonl');
  // A home of its own, so the user's ~/.ssh plays no part.
  const home = path.join(dataDir, 'home');
  mkdirSync(home, { recursive: true });
  const { app, page } = await launchWith(path.join(dataDir, 'app'), {
    env: { HOME: home, SUITE_EGRESS_LOOPBACK: 'listed', SUITE_EGRESS_RECORD: record },
  });
  try {
    const core = reconnectingCoreClient(page);
    const direct = await postgresConnection(core);
    const tunnelled = await sshPostgresConnection(core, pathPicker(app, page));
    await reloadApp(page);
    await connect(page, direct.name);
    await connect(await openNewWindow(app), tunnelled.name);

    const { settings, network } = pagesFor(page);
    await network.open(settings);
    const entries = await network.entries();
    expect(entries.map((entry) => entry.hostPort).sort()).toEqual(recorded(record));

    const owners = new Map(entries.map((entry) => [entry.hostPort, entry.owner]));
    const directPort = direct.port ?? 0;
    expect(owners.get(`${direct.host ?? ''}:${directPort}`)).toBe(`Connection ${direct.name}`);
    const bastion = tunnelled.ssh?.hops[0];
    expect(owners.get(`${bastion?.host ?? ''}:${bastion?.port ?? 22}`)).toBe(`Connection ${tunnelled.name}`);
    // The SSH tunnel's local end, which the driver connected to, belongs to the tunnelled connection too.
    expect(entries.filter((entry) => entry.owner === `Connection ${tunnelled.name}`)).toHaveLength(2);
  } finally {
    await closeApp(app);
  }
});

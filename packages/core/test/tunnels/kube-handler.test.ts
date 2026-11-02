import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createFakeDriver } from '@suite/driver-api';
import { createCoreClient, createMemoryPair } from '@suite/rpc';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createMemoryStore, silentLogger, startCore, type CoreHandle } from '#core/index';
import { fakeMain } from '../runtime/fakes';

// connections.cloud.kube* (WP 5.19 §3.3): the configured kubectl, approved on the calling window; the parameters
// checked and a kubeconfig that was never chosen refused (notChosen) before anything runs.

const FIXTURES = path.join(import.meta.dirname, 'fixtures');
const KUBECTL = path.join(FIXTURES, 'bin', 'kubectl');

let temp = '';
const handles: CoreHandle[] = [];
beforeEach(() => {
  temp = mkdtempSync(path.join(tmpdir(), 'suite-kube-handler-'));
});
afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
  rmSync(temp, { recursive: true, force: true });
});

function start() {
  const main = fakeMain({ confirmProgram: true });
  const store = createMemoryStore();
  store.settings.set('connections.kubectlPath', KUBECTL);
  const core = startCore({
    parentPort: null,
    paths: {
      dataDir: path.join(temp, 'data'),
      tempDir: path.join(temp, 'tmp'),
      logsDir: path.join(temp, 'logs'),
    },
    store,
    logger: silentLogger,
    validateResults: true,
    drivers: [createFakeDriver().descriptor],
    main: main.main,
  });
  handles.push(core);
  const [client, server] = createMemoryPair();
  core.connect(server);
  return {
    client: createCoreClient(client, { windowId: 'w1', validateResults: true }),
    programs: main.programs,
  };
}

describe.skipIf(process.platform === 'win32')('connections.cloud.kube*', () => {
  it('lists the contexts, namespaces and targets through the approved kubectl', async () => {
    const { client, programs } = start();
    const { contexts } = await client.connections.cloud.kubeContexts({ kubeconfig: null });
    expect(contexts.find((c) => c.current)?.name).toBe('staging');
    const { namespaces } = await client.connections.cloud.kubeNamespaces({
      kubeconfig: null,
      context: 'staging',
    });
    expect(namespaces).toContain('data');
    const { targets } = await client.connections.cloud.kubeTargets({
      kubeconfig: null,
      context: 'staging',
      namespace: 'data',
    });
    expect(targets.length).toBeGreaterThan(0);
    expect(programs[0]).toMatchObject({ windowId: 'w1', use: 'kubectl', program: KUBECTL });
  });

  it('refuses a kubeconfig the user never chose, before kubectl runs', async () => {
    const { client, programs } = start();
    const kubeconfig = path.join(temp, 'config.json');
    writeFileSync(kubeconfig, readFileSync(path.join(FIXTURES, 'kube.json'), 'utf8'));
    await expect(client.connections.cloud.kubeContexts({ kubeconfig })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notChosen' },
    });
    expect(programs).toEqual([]);
  });
});

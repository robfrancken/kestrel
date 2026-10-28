import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { ProvisionProfile, ProvisionRun, ProvisionRunState } from '@suite/contracts';
import { createEgressGate, memoryLedgerSink } from '@suite/egress';
import {
  createCoreClient,
  createMainClient,
  createMainServer,
  createMemoryPair,
  type CoreClient,
} from '@suite/rpc';
import { openSshSession, type SshSession } from '@suite/ssh';

import { createMemoryStore, silentLogger, startCore, type CoreHandle } from '#core/index';
import { shellQuote } from '#core/util/shell-quote';

// The provisioning VM tests' helpers (deploy Phase 3 plan §6 PR 9; test/vm/README.md). `pnpm test:vm` sets
// SUITE_VM_STATE to test/vm/.state, which `pnpm test:vm:up` filled: each VM's address in vms.json, the run's test key,
// and the password root and `ubuntu` were given. The password is read only to try a password login, and never printed:
// no assertion message and no error here holds it.

export const STATE = process.env['SUITE_VM_STATE']?.trim() ?? '';

export interface Vm {
  name: string;
  release: '24.04' | '26.04';
  address: string;
}

/** The VMs `pnpm test:vm:up` launched; none without SUITE_VM_STATE (the tests then skip). */
export function vms(): Vm[] {
  if (STATE === '') return [];
  return (JSON.parse(readFileSync(path.join(STATE, 'vms.json'), 'utf8')) as { vms: Vm[] }).vms;
}

export const KEY = (): string => path.join(STATE, 'id_ed25519');
/** The test key's public line, as a profile authorises it. */
export const PUBLIC_KEY = (): string => readFileSync(`${KEY()}.pub`, 'utf8').trim();
const password = (): string => readFileSync(path.join(STATE, 'root-password'), 'utf8').trim();

const gate = createEgressGate({ sink: memoryLedgerSink() });

/**
 * The test's own session to `vm`, as `user`: by the test key (or `keyFile`), or by the run's password. The VMs are
 * throwaway ones on Multipass's own network, so their host key is accepted as it is; the core under test asks for it as
 * it always does.
 */
export function vmSession(
  vm: Vm,
  user: string,
  by: 'key' | 'password' = 'key',
  keyFile: string = KEY(),
): Promise<SshSession> {
  return openSshSession({
    hops: [
      by === 'key'
        ? { host: vm.address, port: 22, user, auth: 'key', keyFiles: [keyFile], agent: null }
        : { host: vm.address, port: 22, user, auth: 'password', keyFiles: [], agent: null },
    ],
    keepaliveIntervalMs: 10_000,
    keepaliveCountMax: 3,
    readyTimeoutMs: 20_000,
    verifyHostKey: () => Promise.resolve('accept'),
    keyboardInteractive: () => Promise.resolve(null),
    getSecret: (_hop, kind) => Promise.resolve(by === 'password' && kind === 'password' ? password() : null),
    openSocket: (target, signal) =>
      gate.connectTcp(
        { ...target, protocol: 'ssh' },
        { applet: 'deploy', reason: 'provisioning VM test', source: { kind: 'server', id: vm.name } },
        signal,
      ),
  });
}

/** Whether `user` gets in with `by` now: a new session each time, closed at once. */
export async function logsIn(vm: Vm, user: string, by: 'key' | 'password'): Promise<boolean> {
  try {
    await (await vmSession(vm, user, by)).close();
    return true;
  } catch {
    return false;
  }
}

/** Runs a bash script as root over a new session and resolves its stdout; fails on a non-zero exit, with its stderr. */
export async function asRoot(vm: Vm, script: string): Promise<string> {
  const session = await vmSession(vm, 'root');
  try {
    const result = await session.exec(`bash -c ${shellQuote(script)}`);
    if (result.code !== 0) throw new Error(`exit ${result.code}: ${result.stderr.trim()}`);
    return result.stdout;
  } finally {
    await session.close();
  }
}

/** Polls `test` every two seconds until it is true or `timeoutMs` passes; resolves whether it became true. */
export async function eventually(test: () => Promise<boolean>, timeoutMs: number): Promise<boolean> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    if (await test()) return true;
    if (Date.now() > until) return false;
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

/** A profile for the VMs: the test key for the deploy user, PHP 8.4, NodeSource's Node 24, MySQL, swap and fail2ban. */
export function vmProfile(patch: Partial<ProvisionProfile> = {}): ProvisionProfile {
  return {
    version: 1,
    php: ['8.4'],
    cliDefault: '8.4',
    database: 'mysql',
    redis: false,
    node: { source: 'nodesource', major: 24 },
    deployUser: 'deploy',
    authorizedKeys: [PUBLIC_KEY()],
    rootLogin: 'keys',
    swapMiB: 1024,
    timezone: 'Europe/Berlin',
    unattendedUpgrades: true,
    fail2ban: true,
    ...patch,
  };
}

export interface VmCore {
  core: CoreHandle;
  client: CoreClient;
  /** A Server record for `vm`, as root by the test key. */
  server(vm: Vm): Promise<string>;
  /** Plans with `profile` and applies the hash shown; resolves the run's id. */
  provision(serverId: string, profile: ProvisionProfile): Promise<string>;
  /** The run once it is in a state `done` accepts; fails past `timeoutMs`. */
  until(provisionId: string, done: (run: ProvisionRun) => boolean, timeoutMs?: number): Promise<ProvisionRun>;
  close(): void;
}

const FINAL: readonly ProvisionRunState[] = ['succeeded', 'failed', 'cancelled'];
export const finished = (run: ProvisionRun): boolean => FINAL.includes(run.state);

/**
 * A core with a memory store, every prompt answered as the person at the window would here: each VM's host key trusted
 * and saved once, each rung's confirmation given (typing what a typed rung expects).
 */
export function vmCore(): VmCore {
  const store = createMemoryStore();
  const [mainClient, mainServer] = createMemoryPair();
  createMainServer({ handlers: { 'main.confirmProgram': () => ({ confirmed: true }) } }).connect(mainServer);
  const dataDir = mkdtempSync(path.join(tmpdir(), 'suite-provision-vm-'));
  const core = startCore({
    parentPort: null,
    paths: { dataDir, tempDir: dataDir, logsDir: dataDir },
    store,
    logger: silentLogger,
    main: createMainClient(mainClient),
    validateResults: true,
  });
  const [transport, port] = createMemoryPair();
  core.connect(port);
  const client = createCoreClient(transport, { windowId: 'w1', validateResults: true });
  client.on('prompt.request', (prompt) => {
    if (prompt.kind === 'hostKey')
      void client.prompts.respond({
        promptId: prompt.promptId,
        response: { kind: 'hostKey', decision: 'acceptAndSave' },
      });
    else if (prompt.kind === 'confirm')
      void client.prompts.respond({
        promptId: prompt.promptId,
        response: {
          kind: 'confirm',
          confirmed: true,
          ...(prompt.typed ? { typedText: prompt.typed.expected } : {}),
        },
      });
  });
  store.savedPathGrants.put({
    kind: 'key',
    path: realpathSync(KEY()),
    chosen: KEY(),
    folderId: null,
    chosenAt: new Date().toISOString(),
  });

  return {
    core,
    client,

    async server(vm) {
      const { id } = await client.servers.create({
        draft: {
          name: vm.name,
          host: vm.address,
          port: 22,
          user: 'root',
          auth: 'key',
          keyPath: KEY(),
          jumpHosts: [],
          environment: 'development',
          color: null,
          secretPolicy: 'store',
        },
      });
      return id;
    },

    async provision(serverId, profile) {
      const plan = await client.deploy.provision.plan({ serverId, profile });
      const { provisionId } = await client.deploy.provision.apply({ planId: plan.planId, hash: plan.hash });
      return provisionId;
    },

    async until(provisionId, done, timeoutMs = 40 * 60_000) {
      const started = Date.now();
      for (;;) {
        const run = await client.deploy.provision.get({ provisionId });
        if (done(run)) return run;
        if (finished(run) || Date.now() - started > timeoutMs)
          throw new Error(`Provisioning ${provisionId} is ${run.state}: ${JSON.stringify(run.error)}`);
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    },

    close() {
      core.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type {
  DeployProjectSection,
  ProjectEnvironment,
  ProvisionProfile,
  ProvisionRun,
  ProvisionRunState,
  ServerChangeRequest,
  ServerChangeSet,
  ServerJob,
} from '@suite/contracts';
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
import { projectFilePath } from '#core/projects/file';
import { shellQuote } from '#core/util/shell-quote';
import { grantProjectFolder } from '../runtime/fakes';

// The provisioning VM tests' helpers (deploy Phase 3 plan §6 PR 9; test/vm/README.md). `pnpm test:vm` sets
// SUITE_VM_STATE to test/vm/.state, which `pnpm test:vm:up` filled: each VM's address in vms.json, the run's test key,
// and the password root and `ubuntu` were given. The password is read only to try a password login, and never printed:
// no assertion message and no error here holds it.

export const STATE = process.env['SUITE_VM_STATE']?.trim() ?? '';

export interface Vm {
  name: string;
  /** `rocky9`: the Rocky Linux 9 VM, launched only with SUITE_VM_ROCKY_IMAGE (server observability, item 6). */
  release: '24.04' | '26.04' | 'rocky9';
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
  /** A Server record for `vm`, as `user` (root unless said) by the test key. */
  server(vm: Vm, user?: string): Promise<string>;
  /** Plans with `profile` and applies the hash shown; resolves the run's id. */
  provision(serverId: string, profile: ProvisionProfile): Promise<string>;
  /** The run once it is in a state `done` accepts; fails past `timeoutMs`. */
  until(provisionId: string, done: (run: ProvisionRun) => boolean, timeoutMs?: number): Promise<ProvisionRun>;
  /** A Project folder with a project file holding `deploy`, its one environment `vm` linked to `serverId`. */
  project(deploy: DeployProjectSection, serverId: string): Promise<string>;
  /** Plans `request`, applies the hash shown, and resolves the change set and the job once it ends. */
  change(
    serverId: string,
    request: ServerChangeRequest,
  ): Promise<{ changeSet: ServerChangeSet; job: ServerJob }>;
  close(): void;
}

const FINAL: readonly ProvisionRunState[] = ['succeeded', 'failed', 'cancelled'];
export const finished = (run: ProvisionRun): boolean => FINAL.includes(run.state);
const FINAL_JOBS: readonly ServerJob['state'][] = ['succeeded', 'failed', 'reverted', 'cancelled'];
/** The one environment of the Phase 4 scenarios' projects. */
export const ENVIRONMENT: ProjectEnvironment = { key: 'vm', name: 'VM', tag: 'production' };

/**
 * A core with a memory store, every prompt answered as the person at the window would here: each VM's host key trusted
 * and saved once, each rung's confirmation given (typing what a typed rung expects).
 */
export function vmCore(): VmCore {
  const store = createMemoryStore();
  const [mainClient, mainServer] = createMemoryPair();
  createMainServer({ handlers: { 'main.confirmProgram': () => ({ confirmed: true }) } }).connect(mainServer);
  const dataDir = mkdtempSync(path.join(tmpdir(), 'suite-provision-vm-'));
  const dirs = [dataDir];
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

    async server(vm, user = 'root') {
      const { id } = await client.servers.create({
        draft: {
          name: user === 'root' ? vm.name : `${vm.name}-${user}`,
          host: vm.address,
          port: 22,
          user,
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

    async project(deploy, serverId) {
      const root = mkdtempSync(path.join(tmpdir(), 'suite-vm-project-'));
      dirs.push(root);
      grantProjectFolder(store, root);
      mkdirSync(path.dirname(projectFilePath(root)), { recursive: true });
      writeFileSync(
        projectFilePath(root),
        JSON.stringify({ version: 1, name: 'shop', environments: [ENVIRONMENT], deploy }),
      );
      const { id: projectId } = await client.projects.create({ rootPath: root });
      await client.projects.link({
        projectId,
        environmentKey: ENVIRONMENT.key,
        applet: 'shared',
        kind: 'server',
        targetId: serverId,
      });
      return projectId;
    },

    async change(serverId, request) {
      const changeSet = await client.deploy.changes.plan({ serverId, request });
      const { jobId } = await client.deploy.changes.apply({
        changeSetId: changeSet.changeSetId,
        hash: changeSet.hash,
      });
      const started = Date.now();
      for (;;) {
        const job = await client.deploy.jobs.get({ jobId });
        if (FINAL_JOBS.includes(job.state)) return { changeSet, job };
        if (Date.now() - started > 10 * 60_000) throw new Error(`Job ${jobId} is still ${job.state}`);
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    },

    close() {
      core.close();
      for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** What the Phase 4 scenarios need to know of a provisioned VM. */
export interface Provisioned {
  /** The CLI's PHP version, `8.4`: PHP-FPM's log is /var/log/php<php>-fpm.log. */
  php: string;
  database: 'mysql' | 'mariadb';
}

const phpVersion = async (vm: Vm): Promise<string> =>
  (await asRoot(vm, 'php -r \'echo PHP_MAJOR_VERSION, ".", PHP_MINOR_VERSION;\'')).trim();

/**
 * `vm` provisioned as provision.vm.test.ts leaves it, which the deploy Phase 4 scenarios build on (a deploy user, nginx,
 * PHP-FPM, the database, ufw). `pnpm test:vm` runs that file first; a Phase 4 file run on its own (`pnpm test:vm
 * <file>`) on fresh VMs provisions here instead: 24.04 with MySQL, 26.04 with MariaDB and the archive's PHP, installed
 * first since the ondrej PPA builds nothing for it.
 */
export async function provisioned(lab: VmCore, vm: Vm, serverId: string): Promise<Provisioned> {
  const database = vm.release === '24.04' ? 'mysql' : 'mariadb';
  const ready = await asRoot(
    vm,
    `if id -u deploy >/dev/null 2>&1 && systemctl is-active --quiet nginx && systemctl is-active --quiet ${database}; then echo yes; fi`,
  );
  if (ready.trim() !== 'yes') {
    if (vm.release === '26.04')
      await asRoot(
        vm,
        'export DEBIAN_FRONTEND=noninteractive; apt-get update -q && apt-get install -yq php-fpm',
      );
    const php = vm.release === '24.04' ? '8.4' : await phpVersion(vm);
    const run = await lab.until(
      await lab.provision(serverId, vmProfile({ php: [php], cliDefault: php, database })),
      finished,
      40 * 60_000,
    );
    if (run.state !== 'succeeded')
      throw new Error(`Provisioning ${vm.name} ended ${run.state}: ${JSON.stringify(run.error)}`);
  }
  return { php: await phpVersion(vm), database };
}

/** A statement for the engine's own client, as root over the socket (or with /root/.my.cnf, if a test put one there). */
export const sql = (found: Provisioned, statement: string): string =>
  `${found.database === 'mysql' ? 'mysql' : 'mariadb'} -NBe "${statement}"`;

/** Whether `text` holds any six characters in a row of `secret`: the masks may cut a value, never show a piece of it. */
export function showsPartOf(text: string, secret: string): boolean {
  for (let i = 0; i + 6 <= secret.length; i++) if (text.includes(secret.slice(i, i + 6))) return true;
  return false;
}

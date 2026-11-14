import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';

import type {
  DeployProjectSection,
  DeployRun,
  DeployRunState,
  EgressPurpose,
  ProjectEnvironment,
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
import { fingerprintSha256, openSshSession, type SshSession } from '@suite/ssh';

import { createMemoryStore, silentLogger, startCore, type CoreHandle } from '#core/index';
import { projectFilePath } from '#core/projects/file';
import { shellQuote } from '#core/util/shell-quote';
import { grantProjectFolder } from '../runtime/fakes';
import { credential } from './live';

// The deploy applet's Phase 2 integration tests (deploy Phase 2 plan PR 17): a core over real SSH to the test
// environment's php-app and server-lab containers (test/env/README.md), and each test's own session to them, which
// accepts exactly the host keys `pnpm test:env:up` generated, to set things up and read what a change left.

const GENERATED_DIR = process.env['SUITE_TEST_ENV_HOME']?.trim() || path.join(homedir(), '.suite-test-env');
export const KEY = path.join(GENERATED_DIR, 'ssh', 'id_ed25519');
export const SSH_USER = credential('SUITE_SSH_USER');

/** The lab servers, as test/env publishes them. */
export const LAB = {
  'php-app': { host: '127.0.0.1', port: 22023 },
  'server-lab': { host: '127.0.0.1', port: 22024 },
} as const;
export type LabServer = keyof typeof LAB;

const hostKeys = (server: LabServer): string[] =>
  ['ssh_host_ed25519_key.pub', 'ssh_host_rsa_key.pub'].map(
    (file) =>
      readFileSync(path.join(GENERATED_DIR, 'hostkeys', server, file), 'utf8')
        .trim()
        .split(/\s+/)[1] ?? '',
  );

const gate = createEgressGate({ sink: memoryLedgerSink() });

/** The test's own session to a lab server; close it after. */
export function labSession(server: LabServer): Promise<SshSession> {
  const purpose: EgressPurpose = {
    applet: 'deploy',
    reason: 'deploy integration test',
    source: { kind: 'server', id: server },
  };
  return openSshSession({
    hops: [{ ...LAB[server], user: SSH_USER, auth: 'key', keyFiles: [KEY], agent: null }],
    keepaliveIntervalMs: 10_000,
    keepaliveCountMax: 3,
    readyTimeoutMs: 20_000,
    verifyHostKey: (_index, key) =>
      Promise.resolve(
        hostKeys(server).includes(key.keyBase64) && key.fingerprintSha256 === fingerprintSha256(key.keyBase64)
          ? 'accept'
          : 'reject',
      ),
    keyboardInteractive: () => Promise.resolve(null),
    getSecret: () => Promise.resolve(null),
    openSocket: (target, signal) => gate.connectTcp({ ...target, protocol: 'ssh' }, purpose, signal),
  });
}

/** Runs a bash script and resolves its stdout; fails on a non-zero exit, with its stderr. */
export async function sh(session: SshSession, script: string): Promise<string> {
  const result = await session.exec(`bash -c ${shellQuote(script)}`);
  if (result.code !== 0) throw new Error(`exit ${result.code}: ${result.stderr.trim()}`);
  return result.stdout;
}

export { shellQuote };

const FINAL_RUNS: readonly DeployRunState[] = ['succeeded', 'failed', 'cancelled', 'discarded'];
const FINAL_JOBS: readonly ServerJob['state'][] = ['succeeded', 'failed', 'reverted', 'cancelled'];

export interface LabCore {
  core: CoreHandle;
  client: CoreClient;
  /** What main's "Run a program?" box was asked. */
  programs: unknown[];
  /** A Server record for a lab server, with the test key. */
  server(name: LabServer): Promise<string>;
  /** A Project folder with a project file holding `deploy`, its environments, each linked to `servers`. */
  project(input: {
    environments: ProjectEnvironment[];
    deploy: DeployProjectSection;
    servers: string[];
  }): Promise<string>;
  /** The run once it reaches `state`; any other final state fails the test with the run's error. */
  reach(deployId: string, state: DeployRunState, timeoutMs?: number): Promise<DeployRun>;
  /** The job once it ends. */
  finished(jobId: string, timeoutMs?: number): Promise<ServerJob>;
  close(): void;
}

/**
 * A core with a memory store, main's box answered Run, and every prompt the window gets answered as the person at it
 * would here: the lab servers' host keys trusted once and saved, and each rung's confirmation given (typing what a
 * typed rung expects).
 */
export function labCore(): LabCore {
  const dirs: string[] = [];
  const store = createMemoryStore();
  const [mainClient, mainServer] = createMemoryPair();
  const programs: unknown[] = [];
  createMainServer({
    handlers: {
      'main.confirmProgram': (params) => {
        programs.push(params);
        return { confirmed: true };
      },
    },
  }).connect(mainServer);
  const dataDir = mkdtempSync(path.join(tmpdir(), 'suite-deploy-lab-'));
  dirs.push(dataDir);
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
    path: realpathSync(KEY),
    chosen: KEY,
    folderId: null,
    chosenAt: new Date().toISOString(),
  });

  return {
    core,
    client,
    programs,

    async server(name) {
      const { id } = await client.servers.create({
        draft: {
          name,
          ...LAB[name],
          user: SSH_USER,
          auth: 'key',
          keyPath: KEY,
          jumpHosts: [],
          environment: 'development',
          color: null,
          secretPolicy: 'store',
        },
      });
      return id;
    },

    async project({ environments, deploy, servers }) {
      const root = mkdtempSync(path.join(tmpdir(), 'suite-deploy-lab-project-'));
      dirs.push(root);
      grantProjectFolder(store, root);
      mkdirSync(path.dirname(projectFilePath(root)), { recursive: true });
      writeFileSync(
        projectFilePath(root),
        JSON.stringify({ version: 1, name: 'shop', environments, deploy }),
      );
      const { id: projectId } = await client.projects.create({ rootPath: root });
      for (const { key } of environments)
        for (const targetId of servers)
          await client.projects.link({
            projectId,
            environmentKey: key,
            applet: 'shared',
            kind: 'server',
            targetId,
          });
      return projectId;
    },

    async reach(deployId, state, timeoutMs = 180_000) {
      const started = Date.now();
      for (;;) {
        const run = await client.deploy.runs.get({ deployId });
        if (run.state === state) return run;
        if (Date.now() - started > timeoutMs || FINAL_RUNS.includes(run.state))
          throw new Error(`Deploy ${deployId} is ${run.state}, not ${state}: ${JSON.stringify(run.error)}`);
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    },

    async finished(jobId, timeoutMs = 300_000) {
      const started = Date.now();
      for (;;) {
        const job = await client.deploy.jobs.get({ jobId });
        if (FINAL_JOBS.includes(job.state)) return job;
        if (Date.now() - started > timeoutMs) throw new Error(`Job ${jobId} is still ${job.state}`);
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    },

    close() {
      core.close();
      for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
    },
  };
}

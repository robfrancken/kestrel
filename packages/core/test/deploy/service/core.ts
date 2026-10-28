import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type {
  CoreEventName,
  DeployProjectSection,
  DeployRun,
  DeployRunState,
  EventPayload,
  MainMethods,
  PromptRequest,
  ServerDraft,
} from '@suite/contracts';
import {
  createCoreClient,
  createMainClient,
  createMainServer,
  createMemoryPair,
  type CoreClient,
} from '@suite/rpc';
import { afterEach } from 'vitest';

import { silentLogger, startCore, type AppStore, type CoreHandle } from '#core/index';
import { projectFilePath } from '#core/projects/file';
import { createSqliteStore } from '#core/store/sqlite';
import { grantProjectFolder } from '../../runtime/fakes';
import {
  createTestDeployServer,
  useTestDeployBackend,
  type TestDeployServer,
  type TestDeployServerOptions,
} from '../test-server';

// The deploy service's tests: a core with a SQLite store (so a restart can reopen it), the fake deploy server in place
// of SSH and WP 15.2's runner, and a stand-in for main's "Run a program?" box that answers as the test says and records
// what it was shown.

export type ProgramCall = MainMethods['main.confirmProgram']['params'];

export const ENVIRONMENTS = [
  { key: 'local', name: 'Local', tag: 'local' as const },
  { key: 'dev', name: 'Dev', tag: 'development' as const },
  { key: 'staging', name: 'Staging', tag: 'staging' as const },
  { key: 'production', name: 'Production', tag: 'production' as const },
];

export const SECTION: DeployProjectSection = {
  recipe: {
    strategy: 'releases',
    repository: 'git@github.com:example/app.git',
    keepReleases: 5,
    shared: ['.env', 'storage'],
    build: ['composer install --no-dev', 'npm ci && npm run build'],
    migrate: { run: 'php artisan migrate --force', preview: 'laravel' },
    beforeSwitch: ['php artisan optimize'],
    afterSwitch: ['php artisan queue:restart'],
    healthCheck: { url: 'https://app.example.com/up', expectStatus: 200, timeoutSeconds: 30 },
    timeoutMinutes: 30,
    steps: [],
  },
  environments: {
    dev: { path: '/var/www/app-dev', branch: 'main' },
    staging: { path: '/var/www/app-staging', branch: 'develop' },
    production: { path: '/var/www/app', branch: 'main' },
  },
};

export const serverDraft = (extra: Partial<ServerDraft> = {}): ServerDraft => ({
  name: 'web-1',
  host: 'web-1.example.com',
  port: 22,
  user: 'deploy',
  auth: 'agent',
  keyPath: null,
  jumpHosts: [],
  environment: 'staging',
  color: null,
  secretPolicy: 'store',
  ...extra,
});

export interface DeployTestCore {
  core: CoreHandle;
  store: AppStore;
  client: CoreClient;
  server: TestDeployServer;
  /** What main's box was asked, in order. */
  programs: ProgramCall[];
  /** Whether main's box answers Run; change it between calls. */
  main: { confirm: boolean };
  /** What main.copySecret was handed, in order (deploy Phase 4 plan §3.6). */
  secrets: string[];
  /** The store's database file and the core's data folder: where nothing secret may land. */
  files: { database: string; dataDir: string };
  /** Every event the window got, in order. */
  events: Array<{ event: string; payload: unknown }>;
  of<E extends CoreEventName>(event: E): Array<EventPayload<E>>;
  /** Answers this window's confirm prompts: confirmed, typing what a typed rung expects. */
  answer(confirmed?: boolean): void;
  prompts: PromptRequest[];
  /** A Project with a project file (`file` merged in), its environments, web-1 linked to dev and staging. */
  project(file?: Record<string, unknown>): Promise<{ projectId: string; serverId: string; root: string }>;
  /** Resolves with the run once it reaches `state`. */
  reach(deployId: string, state: DeployRunState, timeoutMs?: number): Promise<DeployRun>;
  /** Another core on the same database and fake server: a restart. */
  restart(): DeployTestCore;
}

const WATCHED = [
  'deploy.run.changed',
  'deploy.run.step',
  'deploy.run.output',
  'prompt.request',
  'projects.changed',
] as const;

/** Registers clean-up and returns a starter: each call starts a core with its own store and fake server. */
export function useDeployCore(): (options?: TestDeployServerOptions) => DeployTestCore {
  const handles: CoreHandle[] = [];
  const dirs: string[] = [];
  afterEach(() => {
    for (const handle of handles.splice(0)) handle.close();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
    useTestDeployBackend(null);
  });

  const boot = (file: string, server: TestDeployServer): DeployTestCore => {
    const store = createSqliteStore(file);
    useTestDeployBackend(server);
    const programs: ProgramCall[] = [];
    const secrets: string[] = [];
    const main = { confirm: true };
    const [mainClient, mainServer] = createMemoryPair();
    createMainServer({
      handlers: {
        'main.confirmProgram': (params) => {
          programs.push(params);
          return { confirmed: main.confirm };
        },
        'main.copySecret': ({ secret }) => {
          secrets.push(secret);
          return { copied: true };
        },
      },
    }).connect(mainServer);
    const tempDir = mkdtempSync(path.join(tmpdir(), 'suite-deploy-core-'));
    dirs.push(tempDir);
    const core = startCore({
      parentPort: null,
      paths: { dataDir: tempDir, tempDir, logsDir: tempDir },
      store,
      logger: silentLogger,
      main: createMainClient(mainClient),
      validateResults: true,
    });
    handles.push(core);
    const [transport, port] = createMemoryPair();
    core.connect(port);
    const client = createCoreClient(transport, { windowId: 'w1', validateResults: true });
    const events: DeployTestCore['events'] = [];
    for (const event of WATCHED) client.on(event, (payload: unknown) => events.push({ event, payload }));
    const prompts: PromptRequest[] = [];
    let confirming: boolean | null = null;
    client.on('prompt.request', (prompt) => {
      prompts.push(prompt);
      if (confirming === null || prompt.kind !== 'confirm') return;
      void client.prompts.respond({
        promptId: prompt.promptId,
        response: {
          kind: 'confirm',
          confirmed: confirming,
          ...(prompt.typed ? { typedText: prompt.typed.expected } : {}),
        },
      });
    });
    const t: DeployTestCore = {
      core,
      store,
      client,
      server,
      programs,
      main,
      secrets,
      files: { database: file, dataDir: tempDir },
      events,
      prompts,
      of: (event) => events.filter((e) => e.event === event).map((e) => e.payload) as never,
      answer(confirmed = true) {
        confirming = confirmed;
      },
      async project(file = { deploy: SECTION }) {
        const root = mkdtempSync(path.join(tmpdir(), 'suite-deploy-'));
        dirs.push(root);
        grantProjectFolder(store, root);
        mkdirSync(path.dirname(projectFilePath(root)), { recursive: true });
        writeFileSync(
          projectFilePath(root),
          JSON.stringify({ version: 1, name: 'shop', environments: ENVIRONMENTS, ...file }, null, 2),
        );
        const { id: projectId } = await client.projects.create({ rootPath: root });
        const { id: serverId } = await client.servers.create({ draft: serverDraft() });
        for (const environmentKey of ['dev', 'staging'])
          await client.projects.link({
            projectId,
            environmentKey,
            applet: 'shared',
            kind: 'server',
            targetId: serverId,
          });
        return { projectId, serverId, root };
      },
      async reach(deployId, state, timeoutMs = 5000) {
        const started = Date.now();
        for (;;) {
          const run = await client.deploy.runs.get({ deployId });
          if (run.state === state) return run;
          if (Date.now() - started > timeoutMs)
            throw new Error(`Deploy ${deployId} is ${run.state}, not ${state}`);
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
      },
      restart: () => {
        const previous = handles.indexOf(core);
        if (previous !== -1) handles.splice(previous, 1)[0]?.close();
        return boot(file, server);
      },
    };
    return t;
  };

  return (options = {}) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'suite-deploy-store-'));
    dirs.push(dir);
    return boot(path.join(dir, 'suite.db'), createTestDeployServer(options));
  };
}

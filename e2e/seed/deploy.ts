import { randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { expect } from '@playwright/test';
import { brand } from '@suite/brand';
import type { DeployRun, ProjectEnvironment } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { Client } from 'ssh2';

import { userFolder, type PickPaths } from '../fixtures/dialogs';
import { phpAppEndpoint, serverLabEndpoint } from '../requires';
import { sshKeyFile } from './connections';
import { answerHostKeys, fingerprintSha256 } from './host-keys';
import { testEnv } from './test-env';

// The deploy applet's e2e seed (deploy applet design §5; test/env/README.md, "PHP app server"). Each test gets its own
// slice of the test environment's php-app container: a branch of the fixture repository /srv/git/app.git and a deploy
// path /srv/deploy/<id>-<environment> per environment, whose health check the container's router answers at
// http://<id>-<environment>.deploy.test:8080. Recipes fetch from /srv/git/app.git, so no test reaches a git host.
// DeployServer reaches php-app over its own SSH connection, not the app's, to commit, to seed a lock and to read what a
// deploy left on the server.
//
// Deploy Phase 2 (plan PR 17): the Server page's specs use server-lab too (test/env/README.md, "server-lab"): Ubuntu
// 24.04 with nginx, PHP-FPM, Supervisor and cron and passwordless sudo. There a test's deploy path gets a live release
// of its own (liveRelease), and a deploy to php-app and server-lab together fetches from a repository each Server holds
// at the same path, made with fixed names and dates so its commits have the same SHAs on both (sameRepository).

/** The `.env` secret a step may print: the server masks it, so it never reaches the app. */
export const DEPLOY_SECRET = 'e2e-very-secret-db-password';

/** The fixture repository on php-app; recipes fetch from it. */
export const FIXTURE_REPOSITORY = '/srv/git/app.git';

/** Staging (the `confirm` deploy rung by default) and production (`typed`). */
export const DEPLOY_ENVIRONMENTS: ProjectEnvironment[] = [
  { key: 'staging', name: 'Staging', tag: 'staging' },
  { key: 'production', name: 'Production', tag: 'production' },
];

/** The server lock, inside a deploy path: the runner's metadata folder is named after the executable (D13). */
const LOCK_DIR = `.${brand.executableName}/lock`;

/** POSIX single quotes, as the core's shellQuote: every value a command inserts goes through it. */
function shellQuote(text: string): string {
  return `'${text.replaceAll("'", `'\\''`)}'`;
}

/** The test environment's deploy targets. */
export type DeployHost = 'php-app' | 'server-lab';

const endpointOf = (host: DeployHost): Promise<{ host: string; port: number }> =>
  host === 'php-app' ? phpAppEndpoint() : serverLabEndpoint();

/** A server's public host keys, base64, as `pnpm test:env:up` generated them. */
async function hostKeysOf(host: DeployHost): Promise<string[]> {
  const dir = path.join((await testEnv()).testEnvHome(), 'hostkeys', host);
  return readdirSync(dir)
    .filter((file) => file.endsWith('.pub'))
    .map((file) => readFileSync(path.join(dir, file), 'utf8').trim().split(/\s+/)[1] ?? '');
}

/**
 * Saves `target` as a Server named after it, reached with the test key (picked first, as the user would) as the test
 * user unless `user` names another login. Its host key isn't trusted yet: testServers does that.
 */
export async function createTestServer(
  core: CoreClient,
  target: DeployHost,
  keyPath: string,
  user?: string,
): Promise<string> {
  const { host, port } = await endpointOf(target);
  const server = await core.servers.create({
    draft: {
      name: target,
      host,
      port,
      user: user ?? (await testEnv()).testCredentials().sshUser,
      auth: 'key',
      keyPath,
      jumpHosts: [],
      environment: 'staging',
      color: null,
      secretPolicy: 'ask',
    },
  });
  return server.id;
}

/** Tests each Server, as Test in Settings would, accepting and saving the generated host keys of `targets` only. */
export async function testServers(
  core: CoreClient,
  serverIds: string[],
  targets: DeployHost[],
): Promise<void> {
  const expected = new Map<string, string[]>();
  for (const target of targets) {
    const { host, port } = await endpointOf(target);
    expected.set(`${host}:${port}`, (await hostKeysOf(target)).map(fingerprintSha256));
  }
  const answers = await answerHostKeys(core, { decision: 'acceptAndSave', expected });
  try {
    for (const id of serverIds) {
      const tested = await core.servers.test({ id });
      expect(tested.ok, JSON.stringify(tested)).toBe(true);
    }
  } finally {
    answers.stop();
  }
}

/** One test's slice of php-app, over its own SSH connection. Close it with dispose(). */
export class DeployServer {
  /** The test's id: its branch, and the prefix of its deploy paths and health-check hosts. */
  id = `e${randomBytes(5).toString('hex')}`;

  private constructor(
    private readonly client: Client,
    /** Which server this is. */
    readonly host: DeployHost,
  ) {}

  /**
   * Connects to `target` (php-app unless said) as the test user with the test key, accepting only its generated host
   * keys. On php-app, it creates the test's branch of the fixture repository from main.
   */
  static async connect(target: DeployHost = 'php-app', id?: string): Promise<DeployServer> {
    const { host, port } = await endpointOf(target);
    const keys = await hostKeysOf(target);
    const username = (await testEnv()).testCredentials().sshUser;
    const privateKey = readFileSync(await sshKeyFile());
    const client = new Client();
    await new Promise<void>((resolve, reject) => {
      client.once('ready', resolve);
      client.once('error', reject);
      client.connect({
        host,
        port,
        username,
        privateKey,
        readyTimeout: 30_000,
        hostVerifier: (key: Buffer) => keys.includes(key.toString('base64')),
      });
    });
    const server = new DeployServer(client, target);
    if (id !== undefined) server.id = id;
    if (target === 'php-app')
      await server.sh(`git --git-dir=${FIXTURE_REPOSITORY} branch ${shellQuote(server.branch)} main`);
    return server;
  }

  /** A live release at the environment's path, as a deploy would leave one: public/up answers ok, and a PHP page. */
  async liveRelease(environmentKey: string): Promise<void> {
    const release = `${this.path(environmentKey)}/releases/r1/public`;
    await this.sh(
      [
        'set -e',
        `mkdir -p ${shellQuote(release)}`,
        `printf 'ok\\n' > ${shellQuote(`${release}/up`)}`,
        `printf '%s' '<?php echo php_sapi_name();' > ${shellQuote(`${release}/index.php`)}`,
        `ln -sfn releases/r1 ${shellQuote(`${this.path(environmentKey)}/current`)}`,
      ].join('\n'),
    );
  }

  /** The test's own repository on this server, /srv/git/<id>.git, which sameRepository fills. */
  get repository(): string {
    return `/srv/git/${this.id}.git`;
  }

  /**
   * Commits `version` to main of the test's own repository here, with fixed names and `date`, and answers its SHA:
   * the same commit on every server, so a deploy to several fetches one commit.
   */
  async commitSame(version: string, date: string): Promise<string> {
    const git =
      'GIT_AUTHOR_NAME=Fixture GIT_AUTHOR_EMAIL=fixture@example.com GIT_COMMITTER_NAME=Fixture ' +
      `GIT_COMMITTER_EMAIL=fixture@example.com GIT_AUTHOR_DATE=${date} GIT_COMMITTER_DATE=${date} git`;
    const repo = shellQuote(this.repository);
    const out = await this.sh(
      [
        'set -e',
        'd=$(mktemp -d)',
        `if [ -d ${repo} ]; then git clone -q ${repo} "$d"; else git init -q -b main "$d"; fi`,
        'cd "$d"',
        "mkdir -p public && printf 'ok\\n' > public/up",
        `printf '%s\\n' ${shellQuote(version)} > public/version.txt`,
        'git add -A',
        `${git} -c commit.gpgsign=false commit -q -m ${shellQuote(version)}`,
        `if [ -d ${repo} ]; then git push -q origin main; else git clone -q --bare "$d" ${repo}; fi`,
        'git rev-parse HEAD',
        'rm -rf "$d"',
      ].join('\n'),
    );
    return out.trim();
  }

  get branch(): string {
    return this.id;
  }

  path(environmentKey: string): string {
    return `/srv/deploy/${this.id}-${environmentKey}`;
  }

  healthUrl(environmentKey: string): string {
    return `http://${this.id}-${environmentKey}.deploy.test:8080/up`;
  }

  /** Runs a bash script and resolves its stdout; fails on a non-zero exit. */
  sh(script: string): Promise<string> {
    return new Promise((resolve, reject) => {
      this.client.exec(`bash -c ${shellQuote(script)}`, (error, stream) => {
        if (error) {
          reject(error);
          return;
        }
        let stdout = '';
        let stderr = '';
        stream.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
        stream.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
        stream.on('close', (code: number | null) =>
          code === 0 ? resolve(stdout) : reject(new Error(`exit ${code}: ${stderr.trim()}`)),
        );
      });
    });
  }

  /**
   * What a server set up for the fixture app keeps in shared/: a `.env` holding DEPLOY_SECRET, and the app's two SQLite
   * files, which migrations write.
   */
  async prepareShared(environmentKey: string): Promise<void> {
    const shared = `${this.path(environmentKey)}/shared`;
    const env = [
      'APP_ENV=production',
      'APP_KEY=base64:dGVzdC1rZXktdGVzdC1rZXktdGVzdC1rZXktMTI=',
      `DB_PASSWORD=${DEPLOY_SECRET}`,
    ].join('\n');
    await this.sh(
      `mkdir -p ${shellQuote(`${shared}/database`)} && cd ${shellQuote(shared)} && ` +
        `printf '%s\\n' ${shellQuote(env)} > .env && touch database/database.sqlite database/second.sqlite`,
    );
  }

  /** A checkout of the test's branch at the environment's path, for the `script` strategy, which deploys in place. */
  async cloneInto(environmentKey: string): Promise<void> {
    await this.sh(
      `git clone -q --branch ${shellQuote(this.branch)} ${FIXTURE_REPOSITORY} ${shellQuote(this.path(environmentKey))}`,
    );
  }

  /** Commits files (path → contents) to the test's branch, through a clone on the server, and pushes. */
  async commit(message: string, files: Record<string, string>): Promise<void> {
    const writes = Object.entries(files).map(
      ([file, contents]) =>
        `mkdir -p "$(dirname -- ${shellQuote(file)})" && printf '%s' ${shellQuote(contents)} > ${shellQuote(file)}`,
    );
    await this.sh(
      [
        'set -e',
        'd=$(mktemp -d)',
        `git clone -q --branch ${shellQuote(this.branch)} ${FIXTURE_REPOSITORY} "$d"`,
        'cd "$d"',
        ...writes,
        'git add -A',
        `git -c user.name=Tester -c user.email=tester@example.com commit -qm ${shellQuote(message)}`,
        `git push -q origin HEAD:${shellQuote(this.branch)}`,
        'rm -rf "$d"',
      ].join('\n'),
    );
  }

  /** The release `current` points to, or null when nothing is live. */
  async current(environmentKey: string): Promise<string | null> {
    const link = (
      await this.sh(`readlink -- ${shellQuote(`${this.path(environmentKey)}/current`)} || true`)
    ).trim();
    return link === '' ? null : link.replace(/^releases\//, '');
  }

  /** The release folders on the server, sorted. */
  async releases(environmentKey: string): Promise<string[]> {
    const listing = await this.sh(
      `ls -1 -- ${shellQuote(`${this.path(environmentKey)}/releases`)} 2>/dev/null || true`,
    );
    return listing.split('\n').filter(Boolean).sort();
  }

  /** Whether a file exists at `relative` inside the environment's path. */
  async exists(environmentKey: string, relative: string): Promise<boolean> {
    const found = await this.sh(
      `test -e ${shellQuote(`${this.path(environmentKey)}/${relative}`)} && echo yes || true`,
    );
    return found.trim() === 'yes';
  }

  /** `git status --porcelain` of a `script` strategy's checkout, whose .git holds the metadata folder. */
  async gitStatus(environmentKey: string): Promise<string> {
    return this.sh(
      `git -C ${shellQuote(this.path(environmentKey))} status --porcelain --untracked-files=all`,
    );
  }

  /** Whether a deploy holds the server lock on the environment's path (in its metadata folder, §3.3). */
  locked(environmentKey: string): Promise<boolean> {
    return this.exists(environmentKey, LOCK_DIR);
  }

  /**
   * Takes the lock as `by`'s deploy on another machine would while going live, and returns that deploy's id. It refuses
   * new deploys; its owner process is gone, so it can be broken.
   */
  async seedLock(environmentKey: string, by: string): Promise<string> {
    const deployId = `${this.id}-elsewhere`;
    const owner = JSON.stringify({
      deployId,
      by,
      state: 'activating',
      pid: 999_999,
      since: new Date().toISOString(),
      releaseId: null,
    });
    const dir = `${this.path(environmentKey)}/${LOCK_DIR}`;
    await this.sh(
      `mkdir -p ${shellQuote(dir)} && printf '%s\\n' ${shellQuote(owner)} > ${shellQuote(`${dir}/owner.json`)}`,
    );
    return deployId;
  }

  /** Removes the test's deploy paths, branch and repository, then closes the connection. */
  async dispose(): Promise<void> {
    try {
      await this.sh(
        `rm -rf -- /srv/deploy/${this.id}-* ${shellQuote(this.repository)}` +
          (this.host === 'php-app'
            ? `; git --git-dir=${FIXTURE_REPOSITORY} branch -D ${shellQuote(this.branch)} >/dev/null`
            : ''),
      );
    } finally {
      this.client.end();
    }
  }
}

/** A `releases` recipe for this test's paths: the fixture repository, nothing shared, no migrations or health check. */
export function releasesSection(
  server: DeployServer,
  recipe: Record<string, unknown>,
  environments: readonly string[] = ['staging'],
): Record<string, unknown> {
  return {
    recipe: {
      strategy: 'releases',
      repository: FIXTURE_REPOSITORY,
      shared: [],
      migrate: null,
      healthCheck: null,
      ...recipe,
    },
    environments: Object.fromEntries(
      environments.map((key) => [key, { path: server.path(key), branch: server.branch }]),
    ),
  };
}

export interface DeployProject {
  root: string;
  projectId: string;
  /** The first Server's id. */
  serverId: string;
  /** Each Server's id, by its host. */
  serverIds: Partial<Record<DeployHost, string>>;
  /** The project file, `.<executableName>/project.json` in the Project folder. */
  projectFile: string;
}

/**
 * A Project folder named shop with staging and production, its project file holding `deploy` (no recipe when left
 * out), and a saved Server for each of `servers` (php-app when left out), named after it. Unless `link` is false, each
 * Server is linked to both environments and its host key is trusted; otherwise the spec links it and accepts the key through the app's own prompt. The folder and the
 * Server's key are picked, as the user would (ROB-121). Call reloadApp afterwards: the UI reads Projects and Servers at
 * start-up.
 */
export async function seedDeployProject(
  core: CoreClient,
  pick: PickPaths,
  options: { deploy?: Record<string, unknown>; link?: boolean; servers?: DeployHost[] } = {},
): Promise<DeployProject> {
  const hosts = options.servers ?? ['php-app'];
  const root = path.join(userFolder(), 'shop');
  const projectFile = path.join(root, `.${brand.executableName}`, 'project.json');
  mkdirSync(path.dirname(projectFile), { recursive: true });
  writeFileSync(
    projectFile,
    `${JSON.stringify(
      {
        version: 1,
        name: 'shop',
        environments: DEPLOY_ENVIRONMENTS,
        ...(options.deploy === undefined ? {} : { deploy: options.deploy }),
      },
      null,
      2,
    )}\n`,
  );
  const keyPath = await sshKeyFile();
  await pick('key', [keyPath]);
  const serverIds: Partial<Record<DeployHost, string>> = {};
  for (const name of hosts) serverIds[name] = await createTestServer(core, name, keyPath);
  await pick('project', [root]);
  const project = await core.projects.create({ rootPath: root });
  if (options.link !== false) {
    await testServers(core, Object.values(serverIds), hosts);
    for (const { key } of DEPLOY_ENVIRONMENTS)
      for (const targetId of Object.values(serverIds))
        await core.projects.link({
          projectId: project.id,
          environmentKey: key,
          applet: 'shared',
          kind: 'server',
          targetId,
        });
  }
  const first = serverIds[hosts[0] ?? 'php-app'] ?? '';
  return { root, projectId: project.id, serverId: first, serverIds, projectFile };
}

/** The environment's newest run, as the core records it. */
export async function latestRun(
  core: CoreClient,
  projectId: string,
  environmentKey: string,
): Promise<DeployRun> {
  const { runs } = await core.deploy.runs.list({ projectId, environmentKey, limit: 1 });
  const newest = runs[0];
  if (newest === undefined) throw new Error(`No deploy to ${environmentKey} yet.`);
  return core.deploy.runs.get({ deployId: newest.deployId });
}

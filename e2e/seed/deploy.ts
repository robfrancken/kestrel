import { randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { expect } from '@playwright/test';
import { brand } from '@suite/brand';
import type { DeployRun, ProjectEnvironment } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { Client } from 'ssh2';

import { userFolder, type PickPaths } from '../fixtures/dialogs';
import { phpAppEndpoint } from '../requires';
import { sshKeyFile } from './connections';
import { answerHostKeys, fingerprintSha256 } from './host-keys';
import { testEnv } from './test-env';

// The deploy applet's e2e seed (deploy applet design §5; test/env/README.md, "PHP app server"). Each test gets its own
// slice of the test environment's php-app container: a branch of the fixture repository /srv/git/app.git and a deploy
// path /srv/deploy/<id>-<environment> per environment, whose health check the container's router answers at
// http://<id>-<environment>.deploy.test:8080. Recipes fetch from /srv/git/app.git, so no test reaches a git host.
// DeployServer reaches php-app over its own SSH connection, not the app's, to commit, to seed a lock and to read what a
// deploy left on the server.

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

/** php-app's public host keys, base64, as `pnpm test:env:up` generated them. */
async function phpAppHostKeys(): Promise<string[]> {
  const dir = path.join((await testEnv()).testEnvHome(), 'hostkeys', 'php-app');
  return readdirSync(dir)
    .filter((file) => file.endsWith('.pub'))
    .map((file) => readFileSync(path.join(dir, file), 'utf8').trim().split(/\s+/)[1] ?? '');
}

/** One test's slice of php-app, over its own SSH connection. Close it with dispose(). */
export class DeployServer {
  /** The test's id: its branch, and the prefix of its deploy paths and health-check hosts. */
  readonly id = `e${randomBytes(5).toString('hex')}`;

  private constructor(private readonly client: Client) {}

  /**
   * Connects as the test user with the test key, accepting only php-app's generated host keys, and creates the test's
   * branch from main.
   */
  static async connect(): Promise<DeployServer> {
    const { host, port } = await phpAppEndpoint();
    const keys = await phpAppHostKeys();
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
    const server = new DeployServer(client);
    await server.sh(`git --git-dir=${FIXTURE_REPOSITORY} branch ${shellQuote(server.branch)} main`);
    return server;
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

  /** Removes the test's deploy paths and branch, then closes the connection. */
  async dispose(): Promise<void> {
    try {
      await this.sh(
        `rm -rf -- /srv/deploy/${this.id}-*; git --git-dir=${FIXTURE_REPOSITORY} branch -D ${shellQuote(this.branch)} >/dev/null`,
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
  serverId: string;
  /** The project file, `.<executableName>/project.json` in the Project folder. */
  projectFile: string;
}

/**
 * A Project folder named shop with staging and production, its project file holding `deploy` (no recipe when left
 * out), and a saved Server for php-app. Unless `link` is false, the Server is linked to both environments and its host
 * key is trusted; otherwise the spec links it and accepts the key through the app's own prompt. The folder and the
 * Server's key are picked, as the user would (ROB-121). Call reloadApp afterwards: the UI reads Projects and Servers at
 * start-up.
 */
export async function seedDeployProject(
  core: CoreClient,
  pick: PickPaths,
  options: { deploy?: Record<string, unknown>; link?: boolean } = {},
): Promise<DeployProject> {
  const { host, port } = await phpAppEndpoint();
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
  const server = await core.servers.create({
    draft: {
      name: 'php-app',
      host,
      port,
      user: (await testEnv()).testCredentials().sshUser,
      auth: 'key',
      keyPath,
      jumpHosts: [],
      environment: 'staging',
      color: null,
      secretPolicy: 'ask',
    },
  });
  await pick('project', [root]);
  const project = await core.projects.create({ rootPath: root });
  if (options.link !== false) {
    const fingerprints = (await phpAppHostKeys()).map(fingerprintSha256);
    const answers = await answerHostKeys(core, {
      decision: 'acceptAndSave',
      expected: new Map([[`${host}:${port}`, fingerprints]]),
    });
    try {
      const tested = await core.servers.test({ id: server.id });
      expect(tested.ok, JSON.stringify(tested)).toBe(true);
    } finally {
      answers.stop();
    }
    for (const { key } of DEPLOY_ENVIRONMENTS)
      await core.projects.link({
        projectId: project.id,
        environmentKey: key,
        applet: 'shared',
        kind: 'server',
        targetId: server.id,
      });
  }
  return { root, projectId: project.id, serverId: server.id, projectFile };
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

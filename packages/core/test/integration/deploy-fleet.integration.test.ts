import { randomBytes } from 'node:crypto';

import type { DeployProjectSection } from '@suite/contracts';
import type { SshSession } from '@suite/ssh';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { labCore, labSession, sh, shellQuote, type LabServer } from './deploy-lab';

// A deploy to two Servers at once (deploy Phase 2 plan §3.7, PR 17; DEPLOY-15): php-app and server-lab are linked to
// one environment, prepared together, approved once, switched together, and rolled back together. Both Servers fetch
// from a repository of their own at the same path, /srv/git/<id>.git, made the same way on each with fixed names and
// dates, so its commits have the same SHAs there: a run whose Servers resolve different commits fails before approval.
// Runs in the dev run only (`pnpm test:integration`).

const lab = labCore();
const sessions = new Map<LabServer, SshSession>();
const ids = new Map<LabServer, string>();
const SERVERS: LabServer[] = ['php-app', 'server-lab'];
const id = `f${randomBytes(5).toString('hex')}`;
const path = `/srv/deploy/${id}`;
const repository = `/srv/git/${id}.git`;

beforeAll(async () => {
  for (const server of SERVERS) {
    sessions.set(server, await labSession(server));
    ids.set(server, await lab.server(server));
  }
});
afterAll(async () => {
  for (const session of sessions.values()) {
    await sh(session, `rm -rf -- ${shellQuote(path)} ${shellQuote(repository)}`).catch(() => undefined);
    await session.close();
  }
  lab.close();
});

const on = (server: LabServer): SshSession => {
  const session = sessions.get(server);
  if (!session) throw new Error(`No session to ${server}`);
  return session;
};

/** git with a fixed author, committer and date, so a commit has the same SHA on every Server. */
const git = (date: string) =>
  `GIT_AUTHOR_NAME=Fixture GIT_AUTHOR_EMAIL=fixture@example.com GIT_COMMITTER_NAME=Fixture ` +
  `GIT_COMMITTER_EMAIL=fixture@example.com GIT_AUTHOR_DATE=${date} GIT_COMMITTER_DATE=${date} git`;

/** Commits `version` to main of the test's repository on every Server, and answers its SHA (the same on each). */
async function commit(version: string, date: string): Promise<string> {
  const shas = new Set<string>();
  for (const server of SERVERS) {
    const script = [
      'set -e',
      'd=$(mktemp -d)',
      `if [ -d ${shellQuote(repository)} ]; then git clone -q ${shellQuote(repository)} "$d"; else git init -q -b main "$d"; fi`,
      'cd "$d"',
      'mkdir -p public',
      "printf 'ok\\n' > public/up",
      `printf '%s\\n' ${shellQuote(version)} > public/version.txt`,
      'git add -A',
      `${git(date)} -c commit.gpgsign=false commit -q -m ${shellQuote(version)}`,
      `if [ -d ${shellQuote(repository)} ]; then git push -q origin main; else git clone -q --bare "$d" ${shellQuote(repository)}; fi`,
      'git rev-parse HEAD',
      'rm -rf "$d"',
    ].join('\n');
    shas.add((await sh(on(server), script)).trim());
  }
  expect(shas.size).toBe(1);
  return [...shas][0] ?? '';
}

/** The release `current` points to on a Server. */
const live = async (server: LabServer) =>
  (await sh(on(server), `readlink -- ${shellQuote(`${path}/current`)} || true`))
    .trim()
    .replace(/^releases\//, '');

const SECTION = (): DeployProjectSection => ({
  recipe: {
    strategy: 'releases',
    repository,
    keepReleases: 5,
    shared: [],
    build: ['test -f public/up && echo "built $DEPLOY_COMMIT"'],
    migrate: null,
    beforeSwitch: [],
    afterSwitch: [],
    healthCheck: null,
    timeoutMinutes: 30,
    steps: [],
  },
  // No `servers` list: every linked Server deploys, and the first by name (php-app) is the one that would migrate.
  environments: { dev: { path, branch: 'main' } },
});

describe('a deploy to php-app and server-lab together', () => {
  it('prepares on both, switches both, and Roll back all puts both back', async () => {
    await commit('v1', '2026-10-24T09:00:00Z');
    const projectId = await lab.project({
      environments: [{ key: 'dev', name: 'Dev', tag: 'development' }],
      deploy: SECTION(),
      servers: SERVERS.map((server) => ids.get(server) ?? ''),
    });
    const dev = { projectId, environmentKey: 'dev' };
    await lab.client.deploy.recipe.approve(dev);
    const target = (await lab.client.deploy.targets.list({ projectId })).find(
      (t) => t.environmentKey === 'dev',
    );
    expect(target?.servers.map((s) => s.name)).toEqual(['php-app', 'server-lab']);

    const first = await lab.reach((await lab.client.deploy.start(dev)).deployId, 'succeeded');
    expect(first).toMatchObject({ serverCount: 2, partial: false, live: true });
    expect(first.servers.map((leg) => [leg.serverName, leg.state, leg.live])).toEqual([
      ['php-app', 'succeeded', true],
      ['server-lab', 'succeeded', true],
    ]);
    for (const server of SERVERS)
      expect(await live(server)).toBe(first.servers.find((leg) => leg.serverName === server)?.releaseId);

    const sha = await commit('v2', '2026-10-24T09:05:00Z');
    const second = await lab.reach((await lab.client.deploy.start(dev)).deployId, 'succeeded');
    expect(second.sha).toBe(sha);
    expect(second.servers.every((leg) => leg.sha === sha && leg.live)).toBe(true);
    for (const server of SERVERS) {
      expect((await sh(on(server), `cat ${shellQuote(`${path}/current/public/version.txt`)}`)).trim()).toBe(
        'v2',
      );
      const releases = await lab.client.deploy.releases.list({ ...dev, serverId: ids.get(server) ?? '' });
      expect(releases.current).toBe(second.servers.find((leg) => leg.serverName === server)?.releaseId);
    }

    // Roll back all: undo the second deploy on every Server.
    const back = await lab.reach(
      (await lab.client.deploy.rollback({ ...dev, undoDeployId: second.deployId })).deployId,
      'succeeded',
    );
    expect(back).toMatchObject({ kind: 'rollback', serverCount: 2, partial: false });
    for (const server of SERVERS) {
      expect(await live(server)).toBe(first.servers.find((leg) => leg.serverName === server)?.releaseId);
      expect((await sh(on(server), `cat ${shellQuote(`${path}/current/public/version.txt`)}`)).trim()).toBe(
        'v1',
      );
    }
  }, 600_000);
});

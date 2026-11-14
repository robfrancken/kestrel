import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { deployMetaDir } from '#core/applets/deploy/runner/layout';
import { buildCiStageScript, CI_STAGES, type CiScriptInput } from '#core/applets/deploy/runner/script';
import { ciSandbox, history } from './sandbox';

// Push-to-deploy to several Servers (brief 2026-11-14, B3; 2.69.0): each Server's forced command takes exactly
// `<40-hex sha> <stage>`, and the CI runs every Server's prepare, then every preswitch (the migrate Server alone
// migrates), then every switch, as the app's coordinated switch does. Each stage finds the run it continues from the
// lock this commit's prepare left. `abort` removes what a Server prepared and frees its lock, as the app's cleanup
// does, when another Server failed before any switch.

const recipe: CiScriptInput['recipe'] = {
  repository: 'git@github.com:acme/shop.git',
  php: null,
  keepReleases: 5,
  shared: [],
  build: [],
  migrate: { run: 'php artisan migrate --force', preview: 'laravel' },
  beforeSwitch: [],
  afterSwitch: [],
  healthCheck: null,
  timeoutMinutes: 30,
  steps: [],
};
const input = (migrate: boolean, extra: Partial<CiScriptInput> = {}) => ({
  path: '/srv/deploy/shop',
  environmentKey: 'production',
  branch: 'main',
  recipe,
  migrate,
  ...extra,
});

const runs = mkdtempSync(path.join(tmpdir(), 'suite-ci-stages-'));
afterAll(() => rmSync(runs, { recursive: true, force: true }));

describe('the push-to-deploy script on several Servers', () => {
  it('is the same text for the same recipe, bash parses it, and only the migrate Server’s migrates', () => {
    const text = buildCiStageScript(input(true));
    expect(buildCiStageScript(input(true))).toBe(text);
    expect(spawnSync('bash', ['-n', '-c', text]).status).toBe(0);
    expect(text).toContain('deploy_run migrate');
    expect(buildCiStageScript(input(false))).not.toContain('deploy_run migrate');
    expect(CI_STAGES).toEqual(['prepare', 'preswitch', 'switch', 'abort']);
  });

  it.skipIf(process.platform === 'win32')(
    'exits 2 before anything runs for anything but "<40-hex sha> <stage>"',
    () => {
      const dir = mkdtempSync(path.join(runs, 'refuse-'));
      const deployPath = path.join(dir, 'app');
      const pwned = path.join(dir, 'pwned');
      const text = buildCiStageScript(input(true, { path: deployPath }));
      const sha = 'a'.repeat(40);
      for (const sent of [
        undefined,
        '',
        sha,
        `${sha} deploy`,
        `${sha} prepare `,
        `${sha}  prepare`,
        `${sha} prepare extra`,
        `${sha} prepare; touch ${pwned}`,
        `${sha} $(touch ${pwned})`,
        `${sha}\nprepare`,
        `${'a'.repeat(64)} prepare`,
        `${sha.toUpperCase()} prepare`,
        `prepare ${sha}`,
        `main prepare`,
      ]) {
        const env: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin', HOME: dir };
        if (sent !== undefined) env['SSH_ORIGINAL_COMMAND'] = sent;
        const result = spawnSync('bash', ['-c', text], { env, encoding: 'utf8' });
        expect([JSON.stringify(sent), result.status]).toEqual([JSON.stringify(sent), 2]);
        expect(result.stderr).toContain('one full commit SHA and a stage');
      }
      expect(existsSync(pwned)).toBe(false);
      expect(existsSync(deployPath)).toBe(false);
    },
  );

  describe.skipIf(process.platform === 'win32')('a deploy it runs', () => {
    /** Two Servers' scripts (the first migrates) for one repository, each with its own path on this machine. */
    function setUp() {
      const { base, work, sha, env } = ciSandbox(runs);
      const servers = [true, false].map((migrate, i) => {
        const deployPath = path.join(base, `app-${i + 1}`);
        const file = path.join(base, `deploy-${i + 1}.sh`);
        writeFileSync(
          file,
          buildCiStageScript(input(migrate, { path: deployPath, recipe: { ...recipe, repository: work } })),
          { mode: 0o700 },
        );
        const meta = deployMetaDir(deployPath, 'releases');
        const run = (stage: string) =>
          spawnSync('bash', [file], {
            env: { ...env, SSH_ORIGINAL_COMMAND: `${sha} ${stage}` },
            encoding: 'utf8',
          });
        return { deployPath, meta, run };
      });
      return { sha, servers };
    }
    const releaseOf = (meta: string) => {
      const [file] = readdirSync(path.join(meta, 'releases'));
      return JSON.parse(readFileSync(path.join(meta, 'releases', file!), 'utf8')) as {
        releaseId: string;
        activatedAt: string | null;
        migrationsRan: number;
        by: string;
      };
    };

    it('prepares, preswitches and switches every Server, and the migrate one alone migrates', () => {
      const { servers } = setUp();
      for (const stage of ['prepare', 'preswitch', 'switch'])
        for (const server of servers) {
          const done = server.run(stage);
          expect([stage, done.status, done.stderr]).toEqual([stage, 0, '']);
          if (stage !== 'switch') expect(existsSync(path.join(server.meta, 'lock'))).toBe(true);
        }
      const [first, second] = servers.map((server) => releaseOf(server.meta));
      expect(first).toMatchObject({ by: 'ci', migrationsRan: 2 });
      expect(second).toMatchObject({ by: 'ci', migrationsRan: 0 });
      expect(first!.activatedAt).not.toBeNull();
      for (const server of servers) {
        expect(readFileSync(path.join(server.deployPath, 'current', 'index.php'), 'utf8')).toContain(
          'echo 1',
        );
        expect(history(server.meta)).toContain('"outcome":"succeeded"');
        expect(history(server.meta).trim().split('\n')).toHaveLength(1);
        expect(existsSync(path.join(server.meta, 'lock'))).toBe(false);
      }
    }, 60_000);

    it('switches nothing a preswitch didn’t reach, and continues nothing another commit prepared', () => {
      const { servers } = setUp();
      const [server] = servers;
      expect(server!.run('switch').status).not.toBe(0);
      expect(server!.run('preswitch').status).not.toBe(0);
      expect(server!.run('prepare').status).toBe(0);
      expect(server!.run('switch').status).not.toBe(0);
      expect(existsSync(path.join(server!.deployPath, 'current'))).toBe(false);
    }, 60_000);

    it('aborts what a Server prepared, never what is live, and aborts nothing twice', () => {
      const { servers } = setUp();
      const [server] = servers;
      expect(server!.run('prepare').status).toBe(0);
      const { releaseId } = releaseOf(server!.meta);
      expect(server!.run('preswitch').status).toBe(0);
      const aborted = server!.run('abort');
      expect(aborted.status).toBe(0);
      expect(existsSync(path.join(server!.deployPath, 'releases', releaseId))).toBe(false);
      expect(existsSync(path.join(server!.meta, 'lock'))).toBe(false);
      expect(server!.run('abort').status).toBe(0);
    }, 60_000);
  });
});

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { deployMetaDir } from '#core/applets/deploy/runner/layout';
import { buildCiScript, type CiScriptInput } from '#core/applets/deploy/runner/script';

// Deploy Phase 4 plan §3.6 (DEPLOY-43; review focus 6): the push-to-deploy script, the forced command of the CI's key.
// It is the same stage library a deploy from the app runs, in one stage: fetch, the check that the commit is on the
// recipe's branch, checkout, build, migrate, switch, health, under the same lock, with "by":"ci" in the history. What
// it deploys comes only from $SSH_ORIGINAL_COMMAND, which must be one full lowercase SHA: anything else exits 2 before
// the library runs (packages/core/test/vm/ci.vm.test.ts proves the rest on real Servers). The body runs detached from
// the SSH channel, as a stage from the app does, and the forced command only follows its log: a cancelled workflow
// stops the follow, never the deploy, so the lock is always released (review of #411).

const input = (extra: Partial<CiScriptInput> = {}): CiScriptInput => ({
  path: '/srv/deploy/shop',
  environmentKey: 'production',
  branch: 'main',
  recipe: {
    repository: 'git@github.com:acme/shop.git',
    php: '8.3',
    keepReleases: 5,
    shared: ['.env', 'storage'],
    build: ['composer install --no-dev --no-interaction', "echo '; rm -rf / #"],
    migrate: { run: 'php artisan migrate --force', preview: 'laravel' },
    beforeSwitch: ['php artisan optimize'],
    afterSwitch: ['php artisan queue:restart'],
    healthCheck: { url: 'https://shop.example.com/up', expectStatus: 200, timeoutSeconds: 30 },
    timeoutMinutes: 30,
    steps: [],
  },
  ...extra,
});

const dir = mkdtempSync(path.join(tmpdir(), 'suite-ci-script-'));
const runs = mkdtempSync(path.join(tmpdir(), 'suite-ci-run-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(runs, { recursive: true, force: true });
});

describe('the push-to-deploy script', () => {
  it('is the same text for the same recipe, and bash parses it', () => {
    const text = buildCiScript(input());
    expect(buildCiScript(input())).toBe(text);
    expect(text.startsWith('#!/usr/bin/env bash\n')).toBe(true);
    const { status, stderr } = spawnSync('bash', ['-n', '-c', text]);
    expect([status, stderr.toString()]).toEqual([0, '']);
  });

  it('deploys only a commit on the recipe’s branch, as one stage under the lock, and says "by":"ci"', () => {
    const text = buildCiScript(input({ branch: 'release/2' }));
    const body = text.slice(text.lastIndexOf('trap deploy_finish EXIT'));
    const order = [
      'deploy_lock preparing',
      'deploy_fetch',
      'merge-base --is-ancestor "$DEPLOY_COMMIT" "refs/heads/$DEPLOY_BRANCH"',
      'deploy_checkout',
      'deploy_shared',
      'deploy_run_list build',
      "DEPLOY_NEW_RELEASE=''",
      'deploy_run migrate',
      'deploy_switch',
      'deploy_health',
      'deploy_unlock',
    ].map((line) => body.indexOf(line));
    expect(order.every((at) => at > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(body).toMatch(/refs\/heads\/\$DEPLOY_BRANCH" \|\| \{[^}]*exit 2; \}/);
    // Nobody approves a migration preview here: the recipe's own approval covers the CI's deploys.
    expect(body).not.toContain('deploy_pretend');
    expect(text).toContain(`DEPLOY_BRANCH='release/2'`);
    expect(text).toContain(`DEPLOY_BY_JSON='"ci"'`);
    expect(text).toMatch(/DEPLOY_META_HEAD='"branch":"release\/2","deployId":"'"\$DEPLOY_ID"'","by":"ci"'/);
    // The recipe's lines are data in quoted assignments, as in every stage.
    expect(text).toContain(`'echo '\\''; rm -rf / #'`);
  });

  it('checks the recipe as every stage does', () => {
    expect(() => buildCiScript(input({ branch: '--upload-pack=x' }))).toThrow(/branch/);
    expect(() =>
      buildCiScript(input({ recipe: { ...input().recipe, repository: 'ext::sh -c id' } })),
    ).toThrow(/repository/);
  });

  it.skipIf(process.platform === 'win32')(
    'exits 2 before anything runs for anything but one full lowercase SHA',
    () => {
      const deployPath = path.join(dir, 'app');
      const pwned = path.join(dir, 'pwned');
      const text = buildCiScript(input({ path: deployPath }));
      const sha = 'a'.repeat(40);
      for (const sent of [
        undefined,
        '',
        ';',
        `${sha}; touch ${pwned}`,
        `$(touch ${pwned})`,
        `\`touch ${pwned}\``,
        `${sha}\n${sha}`,
        sha.slice(0, 12),
        sha.toUpperCase(),
        `${sha} `,
        'main',
        `${'a'.repeat(63)}`,
      ]) {
        const env: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin', HOME: dir };
        if (sent !== undefined) env['SSH_ORIGINAL_COMMAND'] = sent;
        const result = spawnSync('bash', ['-c', text], { env, encoding: 'utf8' });
        expect([JSON.stringify(sent), result.status]).toEqual([JSON.stringify(sent), 2]);
        expect(result.stderr).toContain('one full commit SHA');
      }
      expect(existsSync(pwned)).toBe(false);
      expect(existsSync(deployPath)).toBe(false);
      expect(readdirSync(dir)).toEqual([]);
    },
  );

  // Review of #411, items 1 and 2: the deploy itself, here on this machine's bash, from a repository on disk.
  describe.skipIf(process.platform === 'win32')('a deploy it runs', () => {
    const git = (cwd: string, ...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', ...args], {
        cwd,
        encoding: 'utf8',
      }).trim();

    /**
     * A repository with one commit on main, the script for it, and stand-ins for what this machine may lack (setsid,
     * and GNU tail's --pid and mv's -T, as on a Mac), and a php whose migration preview finds two pending migrations.
     */
    function setUp(recipe: Partial<CiScriptInput['recipe']>) {
      const base = mkdtempSync(path.join(runs, 'run-'));
      const work = path.join(base, 'work');
      mkdirSync(work);
      git(work, 'init', '-q', '-b', 'main');
      writeFileSync(path.join(work, 'index.php'), '<?php echo 1;\n');
      git(work, 'add', '.');
      git(work, 'commit', '-q', '-m', 'one');
      const sha = git(work, 'rev-parse', 'HEAD');
      const bin = path.join(base, 'bin');
      mkdirSync(bin);
      const shim = (name: string, text: string) => {
        writeFileSync(path.join(bin, name), `#!/bin/bash\n${text}\n`);
        chmodSync(path.join(bin, name), 0o755);
      };
      if (spawnSync('setsid', ['true']).error !== undefined)
        shim('setsid', `exec perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV or die' "$@"`);
      if (spawnSync('mv', ['--version']).status !== 0)
        shim(
          'mv',
          'if [ "$1" = -fT ]; then shift; [ "$1" = -- ] && shift; exec /bin/mv -fh -- "$@"; fi\nexec /bin/mv "$@"',
        );
      if (spawnSync('tail', ['--pid=1', '-n', '0', '/dev/null']).status !== 0)
        shim(
          'tail',
          [
            'pid=; args=()',
            'for a in "$@"; do case $a in --pid=*) pid=${a#--pid=} ;; *) args+=("$a") ;; esac; done',
            '/usr/bin/tail "${args[@]}" & t=$!',
            'while kill -0 "$pid" 2>/dev/null; do sleep 0.1; done',
            'sleep 0.5; kill "$t" 2>/dev/null; exit 0',
          ].join('\n'),
        );
      // `php artisan …` succeeds; the preview helper (on stdin) prints its event with two pending migrations.
      shim(
        'php',
        [
          'if [ "${1-}" = artisan ]; then echo "migrated"; exit 0; fi',
          'cat > /dev/null',
          `printf '\\036%s\\037%s\\n' "$4" '{"type":"migrations","driver":"sqlite","pending":[{"name":"a","statements":["create table secret_sql"]},{"name":"b","statements":[]}],"tableMissing":false,"error":null}'`,
        ].join('\n'),
      );
      const deployPath = path.join(base, 'app');
      const file = path.join(base, 'deploy-production.sh');
      writeFileSync(
        file,
        buildCiScript(
          input({
            path: deployPath,
            recipe: {
              ...input().recipe,
              repository: work,
              php: null,
              shared: [],
              build: [],
              migrate: null,
              beforeSwitch: [],
              afterSwitch: [],
              healthCheck: null,
              ...recipe,
            },
          }),
        ),
        { mode: 0o700 },
      );
      const meta = deployMetaDir(deployPath, 'releases');
      const env = {
        PATH: `${bin}:${path.dirname(execFileSync('which', ['git'], { encoding: 'utf8' }).trim())}:/usr/bin:/bin`,
        HOME: base,
        SSH_ORIGINAL_COMMAND: sha,
      };
      return { file, env, meta, deployPath };
    }

    const until = async (check: () => boolean, timeoutMs = 20_000) => {
      const started = Date.now();
      while (!check()) {
        if (Date.now() - started > timeoutMs) throw new Error('timed out');
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    };
    const history = (meta: string) =>
      existsSync(path.join(meta, 'history.jsonl'))
        ? readFileSync(path.join(meta, 'history.jsonl'), 'utf8')
        : '';

    it('goes on when the CI stops following it, and frees the lock', async () => {
      const { file, env, meta } = setUp({ build: ['sleep 2', 'echo built'] });
      const reader = spawn('bash', [file], { env, stdio: ['ignore', 'pipe', 'pipe'] });
      let seen = '';
      reader.stdout.on('data', (chunk: Buffer) => (seen += chunk.toString('utf8')));
      await until(() => seen.includes('"id":"build:1","state":"running"'));
      expect(existsSync(path.join(meta, 'lock'))).toBe(true);
      // The workflow is cancelled: its ssh goes, and with it whatever reads the deploy's output.
      reader.kill('SIGKILL');
      reader.stdout.destroy();
      await until(() => history(meta).includes('"outcome"'));
      expect(history(meta)).toContain('"by":"ci"');
      expect(history(meta)).toContain('"outcome":"succeeded"');
      expect(existsSync(path.join(meta, 'lock'))).toBe(false);
    }, 30_000);

    it('follows the deploy to its end, and exits 0 only when it succeeded', () => {
      const { file, env, meta } = setUp({ build: ['echo built'] });
      const done = spawnSync('bash', [file], { env, encoding: 'utf8' });
      expect(done.status).toBe(0);
      expect(done.stdout).toContain('built');
      expect(history(meta)).toContain('"outcome":"succeeded"');
      const failed = setUp({ build: ['exit 7'] });
      expect(spawnSync('bash', [failed.file], { env: failed.env, encoding: 'utf8' }).status).not.toBe(0);
      expect(existsSync(path.join(failed.meta, 'lock'))).toBe(false);
    }, 30_000);

    it('records when the release went live and how many migrations it ran, never showing their SQL', () => {
      const { file, env, meta } = setUp({
        migrate: { run: 'php artisan migrate --force', preview: 'laravel' },
      });
      const done = spawnSync('bash', [file], { env, encoding: 'utf8' });
      expect(done.status).toBe(0);
      const [release] = readdirSync(path.join(meta, 'releases'));
      const record = JSON.parse(readFileSync(path.join(meta, 'releases', release!), 'utf8')) as {
        activatedAt: string | null;
        migrationsRan: number;
        by: string;
      };
      expect(record.activatedAt).not.toBeNull();
      expect(record.migrationsRan).toBe(2);
      expect(record.by).toBe('ci');
      expect(done.stdout).not.toContain('secret_sql');
    }, 30_000);
  });
});

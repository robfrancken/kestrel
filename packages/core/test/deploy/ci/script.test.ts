import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { buildCiScript, type CiScriptInput } from '#core/applets/deploy/runner/script';

// Deploy Phase 4 plan §3.6 (DEPLOY-43; review focus 6): the push-to-deploy script, the forced command of the CI's key.
// It is the same stage library a deploy from the app runs, in one stage: fetch, the check that the commit is on the
// recipe's branch, checkout, build, migrate, switch, health, under the same lock, with "by":"ci" in the history. What
// it deploys comes only from $SSH_ORIGINAL_COMMAND, which must be one full lowercase SHA: anything else exits 2 before
// the library runs (packages/core/test/vm/ci.vm.test.ts proves the rest on real Servers).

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
afterAll(() => rmSync(dir, { recursive: true, force: true }));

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
});

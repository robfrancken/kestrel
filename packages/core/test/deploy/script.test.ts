import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  buildStageScript,
  previewHelper,
  previewScript,
  railsEnvOf,
} from '#core/applets/deploy/runner/script';
import { shellQuote } from '#core/util/shell-quote';
import type { StageInput } from '#core/applets/deploy/runner/types';

// Deploy applet design §3.4: the stage scripts. The golden files hold each stage's assignments and body; the static
// library (stage.sh) between them is checked once.

const posix = process.platform !== 'win32';
const source = (file: string): string =>
  readFileSync(fileURLToPath(new URL(`../../src/applets/deploy/runner/${file}`, import.meta.url)), 'utf8');
const library = source('stage.sh').trimEnd();
const maskProgram = readFileSync(
  fileURLToPath(new URL('../../src/servers/logs/mask.awk', import.meta.url)),
  'utf8',
);
const envKeysProgram = source('env-keys.awk');

const HOSTILE = "'; rm -rf / #";

const input = (extra: Partial<StageInput> = {}): StageInput => ({
  stage: 'prepare',
  deployId: 'd-0b5e0c7a',
  marker: '0123456789abcdef0123456789abcdef',
  path: '/srv/deploy/shop',
  strategy: 'releases',
  recipe: {
    repository: 'git@github.com:acme/shop.git',
    php: '8.3',
    keepReleases: 5,
    shared: ['.env', 'storage'],
    build: ['composer install --no-dev --no-interaction', 'npm ci && npm run build'],
    migrate: { run: 'php artisan migrate --force', preview: 'laravel' },
    beforeSwitch: ['php artisan optimize'],
    afterSwitch: ['php artisan queue:restart'],
    healthCheck: { url: 'https://shop.example.com/up', expectStatus: 200, timeoutSeconds: 30 },
    timeoutMinutes: 30,
    steps: [],
  },
  environmentKey: 'production',
  branch: 'main',
  ref: 'main',
  releaseId: null,
  sha: null,
  by: 'Ada Lovelace',
  startedAt: '2026-10-20T10:42:12.000Z',
  migrationCount: 0,
  ...extra,
});

/** The script without the library and the mask program, which every stage shares. */
const outline = (text: string): string =>
  text
    .replace(library, '# … stage.sh …')
    .replace(shellQuote(maskProgram), "'# … mask.awk …'")
    .replace(shellQuote(envKeysProgram), "'# … env-keys.awk …'");

const sha = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';
const activate = input({ stage: 'activate', releaseId: '20261020-104212-a1b2c3d', sha, migrationCount: 2 });
const rollback = input({
  stage: 'rollback',
  releaseId: '20261019-090000-9f8e7d6',
  ref: '20261019-090000-9f8e7d6',
});
// Several Servers (deploy Phase 2 plan §3.7): activate in two stages, migrations on the migrate Server only.
const preswitch = input({ stage: 'preswitch', releaseId: '20261020-104212-a1b2c3d', sha, migrate: true });
const preswitchOther = { ...preswitch, migrate: false };
const switchStage = input({
  stage: 'switch',
  releaseId: '20261020-104212-a1b2c3d',
  sha,
  migrationCount: 2,
  migrate: true,
});
// The upload source (deploy Phase 2 plan PR 18): prepare unpacks the archive the core sent instead of fetching.
const uploaded = {
  bytes: 20480,
  sha256: 'c'.repeat(64),
  commits: {
    commit: { sha, subject: 'Ship it: the "new" checkout', author: 'Ada', at: '2026-10-20T10:40:00+02:00' },
    commits: [
      { sha, subject: 'Ship it: the "new" checkout', author: 'Ada', at: '2026-10-20T10:40:00+02:00' },
    ],
    more: 3,
  },
};
const prepareUpload = input({ sha, upload: uploaded });
const scriptStage = input({
  stage: 'script',
  strategy: 'script',
  recipe: { ...input().recipe, steps: ['git pull --ff-only', 'php artisan migrate --force'] },
});

/** Runs the script's assignments in bash and prints the named variables, NUL-separated (arrays element by element). */
function assigned(text: string, names: string[]): string[] {
  const head = text.slice(0, text.indexOf(library));
  const print = names.map((name) => `printf '%s\\0' "\${${name}[@]}"`).join('; ');
  return execFileSync('bash', [], { input: `${head}\n${print}\n`, encoding: 'utf8' })
    .split('\0')
    .slice(0, -1);
}

describe('buildStageScript', () => {
  it.each([
    ['prepare', input()],
    ['activate', activate],
    ['rollback', rollback],
    ['script', scriptStage],
    ['preswitch', preswitch],
    ['preswitch-other', preswitchOther],
    ['switch', switchStage],
    ['prepare-upload', prepareUpload],
  ] as const)('writes the %s stage', async (name, stage) => {
    const { text, runDir, metaDir, stage: built } = buildStageScript(stage);
    expect(built).toBe(stage.stage);
    expect(text.startsWith('#!/usr/bin/env bash\n')).toBe(true);
    expect(text).toContain(library);
    expect(runDir).toBe(`${metaDir}/runs/d-0b5e0c7a`);
    // The script strategy's path is the user's checkout: its metadata folder goes in the checkout's .git, out of the
    // working tree, where git status, git clean and commits never see it.
    const parent = name === 'script' ? '/srv/deploy/shop/.git/' : '/srv/deploy/shop/';
    expect(metaDir.startsWith(parent) && /^\.[a-z0-9-]+$/.test(metaDir.slice(parent.length))).toBe(true);
    // Both strategies' folders at the path (DEPLOY_META and DEPLOY_OTHER_META) keep the brand's name out of the file.
    const folder = metaDir.slice(parent.length);
    const named = outline(text)
      .replaceAll(`/${folder}'`, `/.<executableName>'`)
      .replaceAll(`/${folder}/`, `/.<executableName>/`);
    await expect(named).toMatchFileSnapshot(`golden/${name}.sh.golden`);
  });

  it('builds the script stage for the script strategy only, since the metadata folder depends on it', () => {
    expect(() => buildStageScript({ ...scriptStage, strategy: 'releases' })).toThrow(/strategy/);
    expect(() => buildStageScript(input({ strategy: 'script' }))).toThrow(/strategy/);
    expect(() => buildStageScript({ ...rollback, strategy: 'script' })).toThrow(/strategy/);
  });

  it('includes the migration preview only for prepare with a preview', () => {
    expect(buildStageScript(input()).text).toContain("<<'DEPLOY_PRETEND_END'");
    const none = input({
      recipe: { ...input().recipe, migrate: { run: 'php artisan migrate --force', preview: 'none' } },
    });
    expect(buildStageScript(none).text).not.toContain('deploy_pretend\n');
    expect(buildStageScript(activate).text).not.toContain('DEPLOY_PRETEND_END');
    expect(buildStageScript(input({ recipe: { ...input().recipe, migrate: null } })).text).not.toContain(
      'deploy_pretend\n',
    );
  });

  // 2.66.0: Doctrine's dry run (a Symfony app) and Prisma's own files, beside Laravel's pretend mode; Rails' in 2.81.0.
  it.runIf(posix).each([
    ['laravel', 'php', 'php artisan migrate --force'],
    ['doctrine', 'php', 'php bin/console doctrine:migrations:migrate --no-interaction'],
    ['prisma', 'node', 'npx prisma migrate deploy'],
    ['rails', 'ruby', 'bin/rails db:migrate'],
  ] as const)(
    'writes the %s preview’s helper for %s, and nothing else of the others',
    (preview, runtime, run) => {
      const { text } = buildStageScript(input({ recipe: { ...input().recipe, migrate: { run, preview } } }));
      expect(assigned(text, ['DEPLOY_PRETEND_RUNTIME'])).toEqual([runtime]);
      const helper = previewHelper(preview).text.trimEnd();
      expect(text).toContain(
        `cat > "$DEPLOY_RUN/pretend" <<'DEPLOY_PRETEND_END'\n${helper}\nDEPLOY_PRETEND_END\ndeploy_pretend\n`,
      );
      for (const other of (['laravel', 'doctrine', 'prisma', 'rails'] as const).filter(
        (kind) => kind !== preview,
      ))
        expect(text).not.toContain(previewHelper(other).text.trimEnd());
    },
  );

  // 2.81.0: Rails' preview boots the app in the environment its migrate command names.
  it('reads the migrate command’s RAILS_ENV, else its RACK_ENV, as a plain name', () => {
    for (const [run, environment] of [
      ['RAILS_ENV=production bin/rails db:migrate', 'production'],
      ['bundle exec rake db:migrate RAILS_ENV=staging', 'staging'],
      ['RAILS_ENV="production" bin/rails db:migrate', 'production'],
      ['RACK_ENV=qa bin/rails db:migrate', 'qa'],
      ['RACK_ENV=qa RAILS_ENV=staging bin/rails db:migrate', 'staging'],
      ['bin/rails db:migrate', null],
      ["RAILS_ENV='prod;x' bin/rails db:migrate", null],
      ['MY_RAILS_ENV=production bin/rails db:migrate', null],
    ] as const)
      expect(railsEnvOf(run), run).toBe(environment);
    const helper = previewHelper('rails').text;
    expect(helper.match(/^RAILS_ENV_FROM_MIGRATE = nil$/gm)).toHaveLength(1);
    expect(previewScript('rails', 'bin/rails db:migrate')).toBe(helper);
    const named = previewScript('rails', 'RAILS_ENV=staging bin/rails db:migrate');
    expect(named).toBe(helper.replace('RAILS_ENV_FROM_MIGRATE = nil', "RAILS_ENV_FROM_MIGRATE = 'staging'"));
    const { text } = buildStageScript(
      input({
        recipe: {
          ...input().recipe,
          migrate: { run: 'RAILS_ENV=staging bin/rails db:migrate', preview: 'rails' },
        },
      }),
    );
    expect(text).toContain("\nRAILS_ENV_FROM_MIGRATE = 'staging'\n");
  });

  it('gives each PHP preview the shared event code once, as one script', () => {
    for (const kind of ['laravel', 'doctrine'] as const) {
      const { runtime, text } = previewHelper(kind);
      expect(runtime).toBe('php');
      expect(text.startsWith('<?php\n')).toBe(true);
      expect(text.match(/<\?php/g)).toHaveLength(1);
      expect(text.match(/^declare\(strict_types=1\);$/gm)).toHaveLength(1);
      expect(text).toContain('$emit = static function');
    }
    expect(previewHelper('prisma')).toMatchObject({ runtime: 'node' });
  });

  it('skips migrate when the recipe has none', () => {
    expect(buildStageScript(activate).text).toContain('deploy_run migrate "$DEPLOY_MIGRATE"');
    const plain = { ...activate, recipe: { ...activate.recipe, migrate: null } };
    expect(buildStageScript(plain).text).not.toContain('deploy_run migrate');
  });

  it('runs migrations only on the migrate Server: no preview in its prepare, no migrate in its preswitch', () => {
    const prepare = buildStageScript(input({ migrate: false })).text;
    expect(prepare).not.toContain('DEPLOY_PRETEND_END');
    expect(prepare).not.toContain('deploy_pretend\n');
    expect(buildStageScript(preswitch).text).toContain('deploy_run migrate "$DEPLOY_MIGRATE"');
    expect(buildStageScript(preswitchOther).text).not.toContain('deploy_run migrate');
    expect(buildStageScript(input({ migrate: true })).text).toBe(buildStageScript(input()).text);
  });

  it.runIf(posix)('records no migrations in the release of a Server that doesn’t run them', () => {
    const count = (stage: StageInput) => assigned(buildStageScript(stage).text, ['DEPLOY_MIGRATION_COUNT']);
    expect(count(switchStage)).toEqual(['2']);
    expect(count({ ...switchStage, migrate: false })).toEqual(['0']);
  });

  it('needs to know whether this Server migrates for preswitch and switch, which run on several (review of #279)', () => {
    const unsaid: StageInput = { ...preswitch };
    delete unsaid.migrate;
    expect(() => buildStageScript(unsaid)).toThrow(/migrate/);
    expect(() => buildStageScript({ ...unsaid, stage: 'switch' })).toThrow(/migrate/);
    expect(() =>
      buildStageScript(input({ stage: 'activate', releaseId: preswitch.releaseId, sha })),
    ).not.toThrow();
  });

  it('switches only to a release that isn’t live yet, as a rollback does (review of #279)', () => {
    const guard = '[ "$DEPLOY_RELEASE_ID" != "$DEPLOY_PREVIOUS_ID" ] || deploy_fail';
    expect(buildStageScript(switchStage).text).toContain(guard);
    expect(buildStageScript(rollback).text).toContain(guard);
  });

  it('splits activate at the switch, so the two stages run exactly its steps', () => {
    const body = (stage: StageInput): string[] => {
      const { text } = buildStageScript(stage);
      return text
        .slice(text.indexOf(library) + library.length)
        .trim()
        .split('\n');
    };
    // Both stages start as activate does: the lock, the release, the previous release and php.
    const resume = body(activate).indexOf('deploy_link_php') + 1;
    const [before, after] = [body(preswitch), body(switchStage)];
    expect(before.slice(-2)).toEqual(['DEPLOY_KEEP_LOCK=true', 'DEPLOY_DONE=true']);
    expect(after.slice(0, resume)).toEqual(before.slice(0, resume));
    // Then switch refuses a release that is live already (a switch run again after a hard kill), and goes on as activate.
    expect(after[resume]).toContain('is already live');
    expect([...before.slice(0, -2), ...after.slice(resume + 1)]).toEqual(body(activate));
  });

  it('builds preswitch and switch for the releases strategy, each with the prepared release', () => {
    for (const stage of [preswitch, switchStage]) {
      expect(() => buildStageScript({ ...stage, releaseId: null })).toThrow(/release/);
      expect(() => buildStageScript({ ...stage, strategy: 'script' })).toThrow(/strategy/);
      expect(() => buildStageScript({ ...stage, sha: 'HEAD' })).toThrow(/SHA/);
      expect(assigned(buildStageScript(stage).text, ['DEPLOY_RELEASE_ID', 'DEPLOY_COMMIT'])).toEqual([
        '20261020-104212-a1b2c3d',
        sha,
      ]);
    }
  });

  it.runIf(posix)('parses as bash', () => {
    for (const stage of [input(), activate, rollback, scriptStage, preswitch, preswitchOther, switchStage])
      execFileSync('bash', ['-n'], { input: buildStageScript(stage).text });
  });

  it.runIf(posix)('passes every value through as data, byte for byte', () => {
    const hostile = input({
      by: `Ada "$(id)" '\`whoami\`' \\ ${HOSTILE}`,
      recipe: {
        ...input().recipe,
        build: [HOSTILE, 'echo "$HOME" `id` $(id) && exit 1', "printf '%s' \"a'b\""],
        afterSwitch: [HOSTILE],
        shared: ['.env', 'storage/app/public'],
      },
    });
    const { text } = buildStageScript(hostile);
    expect(assigned(text, ['DEPLOY_BUILD'])).toEqual(hostile.recipe.build);
    expect(assigned(text, ['DEPLOY_AFTER_SWITCH', 'DEPLOY_SHARED_PATHS'])).toEqual([
      HOSTILE,
      '.env',
      'storage/app/public',
    ]);
    const [byJson, historyHead] = assigned(text, ['DEPLOY_BY_JSON', 'DEPLOY_HISTORY_HEAD']);
    expect(JSON.parse(byJson ?? '')).toBe(hostile.by);
    expect(JSON.parse(`{${historyHead ?? ''}}`)).toEqual({
      deployId: 'd-0b5e0c7a',
      kind: 'deploy',
      branch: 'main',
      by: hostile.by,
      startedAt: '2026-10-20T10:42:12.000Z',
    });
    // A hostile value is never part of the script's own syntax: it appears only inside quoted assignments.
    const lines = text.split('\n').filter((line) => line.includes('rm -rf / #'));
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.every((line) => /^DEPLOY_[A-Z_]+=/.test(line))).toBe(true);
  });

  it.runIf(posix)('resolves the health check to this server and keeps the URL as given', () => {
    const http = input({
      recipe: {
        ...input().recipe,
        healthCheck: { url: 'http://t-1.deploy.test:8080/up', expectStatus: 204, timeoutSeconds: 5 },
      },
    });
    expect(
      assigned(buildStageScript(http).text, [
        'DEPLOY_HEALTH_URL',
        'DEPLOY_HEALTH_RESOLVE',
        'DEPLOY_HEALTH_EXPECT',
        'DEPLOY_HEALTH_TIMEOUT',
      ]),
    ).toEqual(['http://t-1.deploy.test:8080/up', 't-1.deploy.test:8080:127.0.0.1', '204', '5']);
    expect(assigned(buildStageScript(input()).text, ['DEPLOY_HEALTH_RESOLVE'])).toEqual([
      'shop.example.com:443:127.0.0.1',
    ]);
  });

  it('unpacks the uploaded archive in prepare instead of fetching, with its size, SHA-256 and commits', () => {
    const { text } = buildStageScript(prepareUpload);
    const body = text.slice(text.indexOf(library) + library.length);
    expect(body).toContain('deploy_unpack\n');
    expect(body).not.toContain('deploy_fetch');
    expect(body).not.toContain('deploy_checkout');
    expect(assigned(text, ['DEPLOY_COMMIT', 'DEPLOY_UPLOAD_BYTES', 'DEPLOY_UPLOAD_SHA256'])).toEqual([
      sha,
      '20480',
      'c'.repeat(64),
    ]);
    // The commits event the stage prints for the plan, as the fetch would have: one line of JSON.
    const [event = ''] = assigned(text, ['DEPLOY_UPLOAD_COMMITS']);
    expect(event).not.toContain('\n');
    expect(JSON.parse(event)).toEqual({ type: 'commits', ...uploaded.commits });
    // A fetch's prepare has none of it.
    expect(outline(buildStageScript(input()).text)).not.toContain('DEPLOY_UPLOAD_');
  });

  it('uploads only to a releases prepare, of a full SHA whose commits it names (upload needs releases)', () => {
    expect(() => buildStageScript({ ...prepareUpload, strategy: 'script', stage: 'script' })).toThrow(
      /upload/,
    );
    expect(() => buildStageScript({ ...activate, upload: uploaded })).toThrow(/upload/);
    expect(() => buildStageScript({ ...prepareUpload, sha: null })).toThrow(/SHA/);
    expect(() => buildStageScript({ ...prepareUpload, sha: 'b'.repeat(40) })).toThrow(/commit/);
    expect(() => buildStageScript({ ...prepareUpload, upload: { ...uploaded, bytes: 0 } })).toThrow(/bytes/);
    expect(() => buildStageScript({ ...prepareUpload, upload: { ...uploaded, bytes: 1.5 } })).toThrow(
      /bytes/,
    );
    expect(() =>
      buildStageScript({ ...prepareUpload, upload: { ...uploaded, sha256: `${'c'.repeat(63)};` } }),
    ).toThrow(/SHA-256/);
  });

  it('refuses values it would have to trust', () => {
    expect(() => buildStageScript(input({ marker: 'x' }))).toThrow(/marker/);
    expect(() => buildStageScript(input({ deployId: 'a/b' }))).toThrow(/deploy id/);
    expect(() => buildStageScript(input({ deployId: 'a\nrm -rf /' }))).toThrow(/deploy id/);
    expect(() => buildStageScript(input({ path: '/var/www/../etc' }))).toThrow(/path/);
    expect(() => buildStageScript({ ...activate, releaseId: null })).toThrow(/release/);
    expect(() => buildStageScript(input({ ref: '--upload-pack=id' }))).toThrow(/ref/);
    expect(() => buildStageScript(input({ branch: 'main..dev' }))).toThrow(/branch/);
    expect(() => buildStageScript({ ...rollback, ref: 'main' })).toThrow(/ref/);
    expect(() => buildStageScript({ ...activate, sha: 'HEAD' })).toThrow(/SHA/);
    const recipe = input().recipe;
    expect(() => buildStageScript(input({ recipe: { ...recipe, shared: ['../../etc'] } }))).toThrow(/shared/);
    expect(() => buildStageScript(input({ recipe: { ...recipe, repository: 'ext::sh -c id' } }))).toThrow(
      /repository/,
    );
    expect(() => buildStageScript(input({ recipe: { ...recipe, php: '8.3 && id' } }))).toThrow(/PHP/);
    expect(() => buildStageScript(input({ recipe: { ...recipe, build: ['a\nb'] } }))).toThrow(/one line/);
    expect(() => buildStageScript(input({ recipe: { ...input().recipe, timeoutMinutes: 0 } }))).toThrow(
      /timeoutMinutes/,
    );
    expect(() => buildStageScript(input({ recipe: { ...input().recipe, keepReleases: 1.5 } }))).toThrow(
      /keepReleases/,
    );
  });
});

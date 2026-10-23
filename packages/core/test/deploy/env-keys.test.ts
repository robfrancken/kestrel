import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, describe, expect, it } from 'vitest';

import { envChangedSince, readEnvKeys } from '#core/applets/deploy/env';
import { deployMetaDir } from '#core/applets/deploy/runner/layout';
import { buildStageScript } from '#core/applets/deploy/runner/script';
import { StageStreamParser } from '#core/applets/deploy/runner/stream';
import type { StageEvent } from '#core/applets/deploy/runner/types';
import { gnuMvShims, LOCAL_ENV, localSession } from './local-shell';

// Deploy Phase 2 plan §3.6 (DEPLOY-17, DEPLOY-18): the `.env` key editor's parser (env-keys.awk) and the keys changed
// since a release went live, run here with this machine's bash, awk and sha256sum, as the Server runs them. Only names
// and emptiness reach the core; the salted hashes stay on the Server.

const posix = process.platform !== 'win32';
const program = fileURLToPath(new URL('../../src/applets/deploy/runner/env-keys.awk', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'deploy-env-keys-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;

/** sha256sum is in /sbin on macOS. */
const ENV = { ...LOCAL_ENV, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' };
const session = () => localSession(ENV);

function envFile(text: string): string {
  count += 1;
  const file = join(root, `env${count}`, '.env');
  mkdirSync(join(root, `env${count}`));
  writeFileSync(file, text);
  return file;
}

/** The values mode, decoded: what the Server hashes, which never leaves it. */
function values(file: string): Map<string, string> {
  const out = execFileSync('awk', ['-v', 'mode=values', '-v', `env=${file}`, '-f', program], {
    input: '',
    encoding: 'utf8',
  });
  const decode = (text: string) =>
    text.replace(/\\(.)/g, (_all, c: string) => ({ n: '\n', t: '\t', '\\': '\\' })[c] ?? c);
  return new Map(
    out
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const tab = line.indexOf('\t');
        return [line.slice(0, tab), decode(line.slice(tab + 1))] as const;
      }),
  );
}

const SAMPLE = [
  '# APP_ENV=commented',
  'APP_NAME=Shop',
  "export APP_KEY='base64:c2VjcmV0=='",
  'DB_PASSWORD="p@ss \\"word\\" #1 \\\\ end"',
  'EMPTY=',
  'EMPTY_QUOTED=""',
  'COMMENTED= # nothing here',
  'INLINE=value # a comment',
  'HASH=abc#def',
  'MULTI="line one',
  'DOTTED.KEY=not a key',
  'line three"',
  "SPACED = 'spaced out'",
  'APP_NAME="Shop again"',
  'CRLF=one\r',
  'lower_case=1',
  '9BAD=no',
  'DOT.TED=skipped',
  '',
].join('\n');

describe.runIf(posix)('the .env parser', () => {
  it('lists each key once, in file order, with whether it is empty', async () => {
    const file = envFile(SAMPLE);
    expect(await readEnvKeys(session(), file)).toEqual({
      file,
      exists: true,
      truncated: false,
      keys: [
        { name: 'APP_NAME', empty: false },
        { name: 'APP_KEY', empty: false },
        { name: 'DB_PASSWORD', empty: false },
        { name: 'EMPTY', empty: true },
        { name: 'EMPTY_QUOTED', empty: true },
        { name: 'COMMENTED', empty: true },
        { name: 'INLINE', empty: false },
        { name: 'HASH', empty: false },
        { name: 'MULTI', empty: false },
        { name: 'SPACED', empty: false },
        { name: 'CRLF', empty: false },
        { name: 'lower_case', empty: false },
      ],
    });
  });

  it('reads values as phpdotenv does: quotes, escapes, comments, lines that go on, the last one set', () => {
    const read = values(envFile(SAMPLE));
    expect(Object.fromEntries(read)).toMatchObject({
      APP_NAME: 'Shop again',
      APP_KEY: 'base64:c2VjcmV0==',
      DB_PASSWORD: 'p@ss "word" #1 \\ end',
      EMPTY: '',
      COMMENTED: '',
      INLINE: 'value',
      HASH: 'abc#def',
      MULTI: 'line one\nDOTTED.KEY=not a key\nline three',
      SPACED: 'spaced out',
      CRLF: 'one',
    });
    expect(read.has('DOTTED.KEY')).toBe(false);
  });

  it('escapes the values it prints, so one line holds one key', () => {
    const read = values(envFile("TABS='a\tb\\\\c'\n"));
    expect(read.get('TABS')).toBe('a\tb\\\\c');
  });

  it('answers a missing file as such, and refuses one it can’t read', async () => {
    const missing = join(root, 'nowhere', '.env');
    expect(await readEnvKeys(session(), missing)).toEqual({
      file: missing,
      exists: false,
      keys: [],
      truncated: false,
    });
    const folder = join(root, 'a-folder');
    mkdirSync(join(folder, '.env'), { recursive: true });
    await expect(readEnvKeys(session(), join(folder, '.env'))).rejects.toMatchObject({ code: 'TOOL_FAILED' });
  });

  it('skips a value over 64 KiB, and reads a hostile one in linear time (review of #291)', async () => {
    const big = `BIG="${'\\'.repeat(70_000)}"\nAFTER=1\n`;
    const worst = (n: number) => `WORST="${'\\"'.repeat(n)}"\nMULTI="${'x\n'.repeat(n)}"\nAFTER=1\n`;
    expect((await readEnvKeys(session(), envFile(big))).keys).toEqual([{ name: 'AFTER', empty: false }]);
    const read = values(envFile(worst(16_000)));
    expect(read.get('WORST')).toBe('"'.repeat(16_000));
    expect(read.get('AFTER')).toBe('1');
    // Four times the input takes about four times as long: a quadratic parser takes about sixteen. A ratio holds where
    // a time limit wouldn't on a busy machine (the dev run's), and the fastest of three reads leaves out load spikes.
    const timed = (n: number) => {
      const file = envFile(worst(n));
      const runs = [0, 1, 2].map(() => {
        const started = process.hrtime.bigint();
        values(file);
        return Number(process.hrtime.bigint() - started);
      });
      return Math.min(...runs);
    };
    expect(timed(16_000) / timed(4_000)).toBeLessThan(9);
  });

  it('lists 500 keys at most', async () => {
    const text = Array.from({ length: 501 }, (_, i) => `KEY_${i}=${i}`).join('\n');
    const listed = await readEnvKeys(session(), envFile(text));
    expect(listed.keys).toHaveLength(500);
    expect(listed.truncated).toBe(true);
  });
});

describe.runIf(posix)('the keys changed since a release went live', () => {
  const MARKER = '0123456789abcdef0123456789abcdef';
  const SHA = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';
  const OLD = '20261020-090000-a1b2c3d';
  const PREVIOUS = '20261022-090000-a1b2c3d';
  const RELEASE = '20261024-090000-a1b2c3d';

  /** A releases path with `previous` live and `release` prepared, locked by deploy d1, then activated. */
  function activated(env: string): { path: string; meta: string; file: string; events: StageEvent[] } {
    count += 1;
    const path = join(root, `app${count}`);
    const meta = deployMetaDir(path, 'releases');
    for (const id of [OLD, PREVIOUS, RELEASE]) mkdirSync(join(path, 'releases', id), { recursive: true });
    mkdirSync(join(meta, 'lock'), { recursive: true });
    mkdirSync(join(meta, 'env'), { recursive: true });
    mkdirSync(join(meta, 'releases'), { recursive: true });
    writeFileSync(join(meta, 'env', `${OLD}.keys`), 'APP_KEY\tstale\n');
    writeFileSync(
      join(meta, 'releases', `${RELEASE}.json`),
      `{"releaseId":"${RELEASE}","sha":"${SHA}","branch":"main","deployId":"d1","by":"Ada","preparedAt":"2026-10-24T09:00:00.000Z","activatedAt":null,"migrationsRan":0}\n`,
    );
    execFileSync('ln', ['-s', `releases/${PREVIOUS}`, join(path, 'current')]);
    writeFileSync(
      join(meta, 'lock', 'owner.json'),
      `{"deployId":"d1","by":"Ada","state":"prepared","pid":1,"since":"2026-10-24T09:00:00.000Z","releaseId":"${RELEASE}"}\n`,
    );
    mkdirSync(join(path, 'shared'));
    const file = join(path, 'shared', '.env');
    writeFileSync(file, env);
    const { text } = buildStageScript({
      stage: 'activate',
      deployId: 'd1',
      marker: MARKER,
      path,
      strategy: 'releases',
      recipe: {
        repository: '/srv/git/app.git',
        php: null,
        keepReleases: 2,
        shared: ['.env'],
        build: [],
        migrate: null,
        beforeSwitch: [],
        afterSwitch: [],
        healthCheck: null,
        timeoutMinutes: 5,
        steps: [],
      },
      environmentKey: 'production',
      branch: 'main',
      ref: 'main',
      releaseId: RELEASE,
      sha: SHA,
      by: 'Ada',
      startedAt: '2026-10-24T09:00:00.000Z',
      migrationCount: 0,
      migrate: true,
    });
    const script = join(root, `activate${count}.sh`);
    writeFileSync(script, text);
    const ran = spawnSync('bash', [script], {
      cwd: path,
      env: { ...ENV, PATH: `${gnuMvShims(root)}${ENV.PATH}` },
    });
    const parser = new StageStreamParser(MARKER);
    const events = [...parser.push(ran.stdout), ...parser.end()];
    return { path, meta, file, events };
  }

  const ENV_TEXT = 'APP_KEY=base64:one\nDB_PASSWORD="hunter 22"\nOLD_FLAG=1\nEMPTY=\n';

  it('records a release’s keys as it goes live: salted hashes only, mode 600, and prunes them with it', () => {
    const { meta, events } = activated(ENV_TEXT);
    const last = events.at(-1);
    expect(last?.type === 'stage' && last.outcome.result).toBe('ok');
    const snapshot = join(meta, 'env', `${RELEASE}.keys`);
    const text = readFileSync(snapshot, 'utf8');
    expect(
      text
        .split('\n')
        .filter(Boolean)
        .map((line) => line.split('\t')[0]),
    ).toEqual(['APP_KEY', 'DB_PASSWORD', 'OLD_FLAG', 'EMPTY']);
    expect(text).toMatch(/^(?:[A-Z_]+\t[0-9a-f]{64}\n)+$/);
    expect(text).not.toContain('base64:one');
    // An error of the parser could print the line it failed on: it goes nowhere (review of #291).
    const stageLibrary = readFileSync(
      fileURLToPath(new URL('../../src/applets/deploy/runner/stage.sh', import.meta.url)),
      'utf8',
    );
    expect(stageLibrary).toContain('"$DEPLOY_ENV_KEYS_PROGRAM" </dev/null 2>/dev/null | deploy_env_hash');
    expect(text).not.toContain('hunter');
    expect(statSync(snapshot).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(meta, 'salt'), 'utf8')).toMatch(/^[0-9a-f]{64}$/);
    expect(statSync(join(meta, 'salt')).mode & 0o777).toBe(0o600);
    // keepReleases 2 keeps the live release and the one before it: the oldest goes, and its keys with it.
    expect(existsSync(join(meta, 'env', `${OLD}.keys`))).toBe(false);
  });

  it('names the keys added, removed and changed since, comparing salted hashes on the Server', async () => {
    const { meta, file } = activated(ENV_TEXT);
    const before = await envChangedSince(session(), { file, metaDir: meta, releaseId: RELEASE });
    expect(before).toEqual({ deployId: 'd1', added: [], removed: [], changed: [] });
    // The same values quoted otherwise read the same.
    writeFileSync(file, "APP_KEY='base64:one'\nDB_PASSWORD='hunter 22'\nOLD_FLAG=\"1\"\nEMPTY=''\n");
    expect(await envChangedSince(session(), { file, metaDir: meta, releaseId: RELEASE })).toEqual({
      deployId: 'd1',
      added: [],
      removed: [],
      changed: [],
    });
    writeFileSync(file, 'APP_KEY=base64:two\nDB_PASSWORD="hunter 22"\nEMPTY=\nMAIL_HOST=smtp.example.com\n');
    expect(await envChangedSince(session(), { file, metaDir: meta, releaseId: RELEASE })).toEqual({
      deployId: 'd1',
      added: ['MAIL_HOST'],
      removed: ['OLD_FLAG'],
      changed: ['APP_KEY'],
    });
  });

  it('has no baseline without the release’s snapshot, and refuses without a .env file', async () => {
    const { meta, file } = activated(ENV_TEXT);
    expect(await envChangedSince(session(), { file, metaDir: meta, releaseId: PREVIOUS })).toBeNull();
    rmSync(file);
    await expect(
      envChangedSince(session(), { file, metaDir: meta, releaseId: RELEASE }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', data: { reason: 'envMissing' } });
  });
});

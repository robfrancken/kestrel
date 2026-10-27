import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { DeployEnvChange } from '@suite/contracts';
import type { SshSession } from '@suite/ssh';
import { afterAll, describe, expect, it } from 'vitest';

import { envFileValue, refuseUnsupportedEnv, writeEnv } from '#core/applets/deploy/env';
import { usablePhp } from '../code/php';
import { LOCAL_ENV, localSession } from './local-shell';

// Deploy Phase 2 plan §3.6 (DEPLOY-18): the write-only `.env` editor. Values go only to the write script's stdin, as
// NUL-separated records, never into its command line, an error or anything the core keeps; the script rewrites the
// file line by line in the same folder and moves it into place. It runs here with this machine's bash, as the Server
// runs it, and Laravel's phpdotenv (the fixture app's vendor folder) reads the result back when it is installed.

const posix = process.platform !== 'win32';
const root = mkdtempSync(join(tmpdir(), 'deploy-env-write-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const program = fileURLToPath(new URL('../../src/applets/deploy/runner/env-keys.awk', import.meta.url));
const autoload = fileURLToPath(new URL('../code/fixtures/laravel/vendor/autoload.php', import.meta.url));
// The local php that can run a script, never a wrapper by name (Lerd's starts a container): see usablePhp.
const php = usablePhp();
const phpdotenv = posix && existsSync(autoload) && php !== null;
let count = 0;

/** A session that records each command it runs: the values must never be in one. */
function recording(): { session: SshSession; commands: string[] } {
  const local = localSession({ ...LOCAL_ENV, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' });
  const commands: string[] = [];
  return {
    commands,
    session: {
      ...local,
      exec: (command, options) => {
        commands.push(command);
        return local.exec(command, options);
      },
      spawn: (command, options) => {
        commands.push(command);
        return local.spawn(command, options);
      },
    },
  };
}

function folder(text?: string): { dir: string; file: string } {
  count += 1;
  const dir = join(root, `app${count}`, 'shared');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, '.env');
  if (text !== undefined) writeFileSync(file, text);
  return { dir, file };
}

const set = (name: string, secret: string | null): DeployEnvChange => ({ name, secret });

/** The values as phpdotenv loads them. */
function loaded(dir: string): Record<string, string> {
  const code = '$d = Dotenv\\Dotenv::createArrayBacked($argv[2]); echo json_encode($d->load());';
  const out = execFileSync(php!, ['-r', `require $argv[1]; ${code}`, autoload, dir], { encoding: 'utf8' });
  return JSON.parse(out) as Record<string, string>;
}

/** The values as env-keys.awk reads them on the Server (decoded). */
function parsed(file: string): Record<string, string> {
  const out = execFileSync('awk', ['-v', 'mode=values', '-v', `env=${file}`, '-f', program], {
    input: '',
    encoding: 'utf8',
  });
  const decode = (text: string) =>
    text.replace(/\\(.)/g, (_all, c: string) => ({ n: '\n', t: '\t', '\\': '\\' })[c] ?? c);
  return Object.fromEntries(
    out
      .split('\n')
      .filter(Boolean)
      .map((line) => [line.slice(0, line.indexOf('\t')), decode(line.slice(line.indexOf('\t') + 1))]),
  );
}

// Review focus 1 and 6: quotes, a dollar, backslashes, a hash, spaces, a percent, and a worker line's ` #`; and
// (review of #291) `="`, which phpdotenv reads as the start of a value over several lines unless it is double-quoted.
const AWKWARD: Record<string, string> = {
  EQUALS_QUOTE: 'a="b',
  ONLY_EQUALS_QUOTE: '="',
  QUOTE_AND_EXPANSION: "it's ${HOME}",
  DOUBLE_DOLLAR: '$${X}',
  ENDS_BACKSLASH: 'end\\',
  ENDS_DOLLAR: 'end$',
  DB_PASSWORD: `p"a's$s\\w o#rd`,
  QUOTES: `it's "quoted"`,
  DOLLARS: 'a$b ${HOME} $$',
  BACKSLASHES: 'C:\\path\\to\\ end\\',
  HASHES: '#fast and # slow',
  WORKER: 'php artisan queue:work --queue=high #fast',
  PERCENT: '100% of %s',
  SPACES: '  padded  ',
  EMPTY: '',
  TAB: 'a\tb',
  UNICODE: 'café ☕',
};

describe('envFileValue', () => {
  it('double-quotes every value, escaping backslashes, double quotes and dollars (review of #291)', () => {
    expect(envFileValue('plain')).toBe('"plain"');
    expect(envFileValue('')).toBe('""');
    expect(envFileValue('a="b')).toBe('"a=\\"b"');
    expect(envFileValue(`it's "a" \\ $x \${HOME}`)).toBe(`"it's \\"a\\" \\\\ \\$x \\\${HOME}"`);
  });
});

describe('refuseUnsupportedEnv', () => {
  it.each([
    ['a new line', 'two\nlines'],
    ['a carriage return', 'two\rlines'],
    ['a NUL', 'a\0b'],
  ])('refuses %s, naming the key and never the value', (_what, secret) => {
    let caught: unknown = null;
    try {
      refuseUnsupportedEnv([set('APP_KEY', 'fine'), set('MAIL_PASSWORD', secret)]);
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'unsupportedEnvValue' } });
    expect(JSON.stringify(caught)).toContain('MAIL_PASSWORD');
    expect(JSON.stringify(caught)).not.toContain(JSON.stringify(secret).slice(1, -1));
  });

  it('takes every value phpdotenv reads back exactly, and removals', () => {
    expect(() =>
      refuseUnsupportedEnv([
        ...Object.entries(AWKWARD).map(([name, secret]) => set(name, secret)),
        set('GONE', null),
      ]),
    ).not.toThrow();
  });
});

describe.runIf(posix)('writeEnv', () => {
  it('writes awkward values that read back exactly, and never puts one in a command', async () => {
    const { dir, file } = folder('APP_NAME=Shop\n');
    const { session, commands } = recording();
    await writeEnv(
      session,
      { file, createFolder: true },
      Object.entries(AWKWARD).map(([name, secret]) => set(name, secret)),
    );
    expect(parsed(file)).toEqual({ APP_NAME: 'Shop', ...AWKWARD });
    expect(commands).toHaveLength(1);
    for (const secret of Object.values(AWKWARD).filter((value) => value.trim().length > 2))
      expect(commands[0]).not.toContain(secret);
    if (phpdotenv) expect(loaded(dir)).toEqual({ APP_NAME: 'Shop', ...AWKWARD });
  });

  it.runIf(phpdotenv)('is read back by phpdotenv as written (fixture app’s vendor)', async () => {
    const { dir, file } = folder();
    await writeEnv(recording().session, { file, createFolder: true }, [set('APP_KEY', `x'y"z\\$w`)]);
    expect(loaded(dir)).toEqual({ APP_KEY: `x'y"z\\$w` });
  });

  it('replaces a key in place, drops a removed one and later copies, appends new ones, and keeps the rest', async () => {
    const { file } = folder(
      [
        '# The app',
        'APP_NAME=Shop',
        'export APP_KEY=old # rotated yearly',
        'OLD_KEY="spans',
        'NOT_A_KEY=inside the old value',
        'two lines"',
        '',
        '  DB_HOST = 127.0.0.1',
        'APP_KEY=a second copy',
        'MAIL_HOST=smtp.example.com', // no new line at the end
      ].join('\n'),
    );
    await writeEnv(recording().session, { file, createFolder: true }, [
      set('APP_KEY', 'new'),
      set('OLD_KEY', null),
      set('DB_HOST', 'db.internal'),
      set('NEW_KEY', 'added'),
      set('NEVER_THERE', null),
    ]);
    expect(readFileSync(file, 'utf8')).toBe(
      [
        '# The app',
        'APP_NAME=Shop',
        'export APP_KEY="new"',
        '',
        '  DB_HOST="db.internal"',
        'MAIL_HOST=smtp.example.com',
        'NEW_KEY="added"',
        '',
      ].join('\n'),
    );
  });

  it('keeps the file’s mode, and makes a new one 600', async () => {
    const kept = folder('APP_NAME=Shop\n');
    chmodSync(kept.file, 0o640);
    await writeEnv(recording().session, { file: kept.file, createFolder: true }, [set('APP_KEY', 'k')]);
    expect(statSync(kept.file).mode & 0o777).toBe(0o640);
    const fresh = folder();
    await writeEnv(recording().session, { file: fresh.file, createFolder: true }, [set('APP_KEY', 'k')]);
    expect(statSync(fresh.file).mode & 0o777).toBe(0o600);
    expect(readFileSync(fresh.file, 'utf8')).toBe('APP_KEY="k"\n');
  });

  it('keeps the file’s group (review of #291), so the app’s user can still read it', async () => {
    const kept = folder('APP_NAME=Shop\n');
    const own = statSync(kept.file).gid;
    const other = execFileSync('id', ['-G'], { encoding: 'utf8' })
      .trim()
      .split(/\s+/)
      .map(Number)
      .find((gid) => gid !== own);
    if (other === undefined) return; // this user is in one group only
    execFileSync('chgrp', [String(other), kept.file]);
    chmodSync(kept.file, 0o640);
    await writeEnv(recording().session, { file: kept.file, createFolder: true }, [set('APP_KEY', 'k')]);
    expect(statSync(kept.file)).toMatchObject({ gid: other });
    expect(statSync(kept.file).mode & 0o777).toBe(0o640);
  });

  it('creates shared/ for the releases strategy only: a script checkout must be there already', async () => {
    count += 1;
    const shared = join(root, `fresh${count}`, 'shared', '.env');
    await writeEnv(recording().session, { file: shared, createFolder: true }, [set('APP_KEY', 'k')]);
    expect(readFileSync(shared, 'utf8')).toBe('APP_KEY="k"\n');
    const checkout = join(root, `fresh${count}`, 'checkout', '.env');
    await expect(
      writeEnv(recording().session, { file: checkout, createFolder: false }, [set('APP_KEY', 'k')]),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', data: { reason: 'envMissing' } });
  });

  it('refuses a .env that is a link or not a file, naming no value, and leaves it alone', async () => {
    const { dir, file } = folder();
    writeFileSync(join(dir, 'real.env'), 'APP_KEY=real\n');
    symlinkSync(join(dir, 'real.env'), file);
    let caught: unknown = null;
    try {
      await writeEnv(recording().session, { file, createFolder: true }, [set('APP_KEY', 'sup3r-secret')]);
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ code: 'TOOL_FAILED' });
    expect(JSON.stringify(caught)).not.toContain('sup3r-secret');
    expect(readFileSync(join(dir, 'real.env'), 'utf8')).toBe('APP_KEY=real\n');
  });
});

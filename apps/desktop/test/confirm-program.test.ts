import { withBrand } from '@suite/brand';
import type { MainMethods } from '@suite/contracts';
import { createMainClient, createMemoryPair } from '@suite/rpc';
import type { BrowserWindow, MessageBoxOptions } from 'electron';
import { describe, expect, it, vi } from 'vitest';

import { createProgramConfirmer } from '../src/main/confirm-program';
import { serveMainRpc } from '../src/main/main-rpc';
import { createSecretService } from '../src/main/secrets';

// ROB-121: main's "Run a program?" box approves a configured program (a transfer tool, the PHP binary, the editor
// command) before its first run. It names the program and what it's for, as plain text, with Cancel as the default;
// only Run approves.

type Params = MainMethods['main.confirmProgram']['params'];

const params = (patch: Partial<Params> = {}): Params => ({
  windowId: 'w1',
  use: 'dumpTool',
  name: 'pg_dump',
  program: '/opt/homebrew/bin/pg_dump',
  args: [],
  ...patch,
});

const WINDOW = { isMinimized: () => false, isVisible: () => true } as unknown as BrowserWindow;

function setup(response = 1) {
  const shown: { parent: BrowserWindow | null; options: MessageBoxOptions }[] = [];
  const show = vi.fn((parent: BrowserWindow | null, options: MessageBoxOptions) => {
    shown.push({ parent, options });
    return Promise.resolve({ response });
  });
  const confirm = createProgramConfirmer({
    windowById: (id) => (id === 'w1' ? WINDOW : null),
    focusedWindow: () => null,
    anyWindow: () => null,
    box: { show },
  });
  const ask = (patch: Partial<Params> = {}, signal = new AbortController().signal) =>
    confirm(params(patch), signal);
  return { ask, show, shown, options: () => shown.at(-1)?.options };
}

const lines = (text: string | undefined): string[] => (text ?? '').split('\n');

describe('createProgramConfirmer', () => {
  it('the box names the program and its use, Cancel is the default, and only Run confirms', async () => {
    const s = setup(1);
    const signal = new AbortController().signal;
    expect(await s.ask({}, signal)).toEqual({ confirmed: false });
    expect(s.shown[0]?.parent).toBe(WINDOW);
    expect(s.options()).toMatchObject({
      type: 'warning',
      title: 'Run a program?',
      message: withBrand('{brand} will run this program as pg_dump, for backups.'),
      buttons: ['Run', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
      signal,
    });
    expect(lines(s.options()?.detail)).toContain('"/opt/homebrew/bin/pg_dump"');
    expect(await setup(0).ask()).toEqual({ confirmed: true });
    expect(await setup(2).ask()).toEqual({ confirmed: false });
    expect(await setup(-1).ask()).toEqual({ confirmed: false });
  });

  it('words each use, and lists the editor’s command template', async () => {
    const s = setup();
    await s.ask({ use: 'restoreTool', name: 'psql', program: '/usr/bin/psql' });
    expect(s.options()?.message).toBe(withBrand('{brand} will run this program as psql, for restores.'));
    await s.ask({ use: 'php', name: '', program: '/usr/bin/php' });
    expect(s.options()?.message).toBe(withBrand('{brand} will run this program as PHP.'));
    expect(lines(s.options()?.detail)).toContain('"/usr/bin/php"');
    await s.ask({ use: 'editor', name: '', program: '/usr/local/bin/code', args: ['code -g {path}:{line}'] });
    expect(s.options()?.message).toBe(withBrand('{brand} will run this program as your editor.'));
    const detail = lines(s.options()?.detail);
    expect(detail).toContain('"/usr/local/bin/code"');
    expect(detail).toContain('"code -g {path}:{line}"');
    for (const { options } of s.shown)
      for (const text of [options.title, options.message, ...(options.buttons ?? [])])
        expect(text).not.toMatch(/\{\w+\}/);
  });

  it('lists a branch recipe’s commands, quoted, with the Project and its folder (local sites design D8)', async () => {
    const s = setup();
    await s.ask({
      use: 'siteCommand',
      name: 'shop',
      program: '/Users/me/Code/shop',
      args: ["'{php}' artisan storage:link", "'{pm}' run build; echo '\u202Edone'"],
    });
    expect(s.options()?.message).toBe(
      withBrand(
        '{brand} will run these commands in branch checkouts of shop. They come from the project file, which anyone who can change the repository can edit.',
      ),
    );
    expect(lines(s.options()?.detail)).toEqual([
      'In:',
      '"/Users/me/Code/shop"',
      '',
      'Commands:',
      `"'{php}' artisan storage:link"`,
      `"'{pm}' run build; echo '\\u{202E}done'"`,
    ]);
  });

  it('lists a site’s own recipe commands, quoted, in its folder, and never says branch checkouts (2.37.0)', async () => {
    const s = setup();
    await s.ask({
      use: 'siteRecipe',
      name: 'shop',
      program: '/Users/me/Code/shop',
      args: ["'{php}' artisan storage:link"],
    });
    expect(s.options()?.message).toBe(
      withBrand(
        '{brand} will run these commands for the site shop, in its folder. They come from the project file, which anyone who can change the repository can edit.',
      ),
    );
    expect(lines(s.options()?.detail)).toEqual([
      'In:',
      '"/Users/me/Code/shop"',
      '',
      'Commands:',
      `"'{php}' artisan storage:link"`,
    ]);
  });

  it('lists a deploy recipe’s repository, health check and commands, quoted, with where it deploys', async () => {
    const s = setup();
    const recipe = {
      project: 'shop',
      environment: 'Production',
      server: 'web-1',
      repository: 'git@github.com:acme/shop.git',
      healthCheckUrl: 'https://shop.example.com/up',
      commands: ['composer install --no-dev', "php artisan migrate --force; echo '\u202Edone'"],
    };
    await s.ask({ use: 'deployRecipe', name: '', program: '/var/www/shop', recipe });
    expect(s.options()?.message).toBe(
      withBrand(
        '{brand} will deploy shop · Production on the server web-1, running what is listed below there: the code it fetches and the commands. It all comes from the project file, which anyone who can change the repository can edit.',
      ),
    );
    expect(lines(s.options()?.detail)).toEqual([
      'In:',
      '"/var/www/shop"',
      '',
      'Fetches from:',
      '"git@github.com:acme/shop.git"',
      '',
      'Health check:',
      '"https://shop.example.com/up"',
      '',
      'Commands:',
      '"composer install --no-dev"',
      '"php artisan migrate --force; echo \'\\u{202E}done\'"',
    ]);

    // Review of #154: fetched code runs too, so a recipe with no command line still asks, showing what it fetches; a
    // script recipe fetches nothing and checks nothing.
    await s.ask({
      use: 'deployRecipe',
      name: '',
      program: '/var/www/shop',
      recipe: { ...recipe, healthCheckUrl: null, commands: [] },
    });
    expect(lines(s.options()?.detail)).toEqual([
      'In:',
      '"/var/www/shop"',
      '',
      'Fetches from:',
      '"git@github.com:acme/shop.git"',
    ]);
    await s.ask({
      use: 'deployRecipe',
      name: '',
      program: '/var/www/shop',
      recipe: { ...recipe, repository: null, healthCheckUrl: null, commands: ['git pull --ff-only'] },
    });
    expect(lines(s.options()?.detail)).toEqual([
      'In:',
      '"/var/www/shop"',
      '',
      'Commands:',
      '"git pull --ff-only"',
    ]);
  });

  it('lists what an upload recipe uploads, and the workers and scheduled lines it installs (deploy Phase 2 plan §5.2)', async () => {
    const s = setup();
    await s.ask({
      use: 'deployRecipe',
      name: '',
      program: '/var/www/shop',
      recipe: {
        project: 'shop',
        environment: 'Production',
        server: 'web-1, web-2',
        repository: null,
        healthCheckUrl: null,
        commands: ['composer install --no-dev'],
        processes: [
          { kind: 'worker', name: 'queue', command: 'php artisan queue:work --tries=3', schedule: null },
          { kind: 'cron', name: 'schedule', command: 'php artisan schedule:run', schedule: '* * * * *' },
          {
            kind: 'cron',
            name: 'r\u202Eeport',
            command: "php artisan report; echo '\u200Bx'",
            schedule: '0 3 * * 1-5',
          },
        ],
        uploadFrom: '/Users/me/Code/shop',
      },
    });
    expect(lines(s.options()?.detail)).toEqual([
      'In:',
      '"/var/www/shop"',
      '',
      'Uploads from:',
      '"/Users/me/Code/shop"',
      '',
      'Commands:',
      '"composer install --no-dev"',
      '',
      'Keeps running:',
      'queue: "php artisan queue:work --tries=3"',
      '',
      'On a schedule:',
      'schedule "* * * * *": "php artisan schedule:run"',
      'r\\u{202E}eport "0 3 * * 1-5": "php artisan report; echo \'\\u{200B}x\'"',
    ]);
    // Processes alone are something to approve, and Phase 1's recipes show as they did.
    await s.ask({
      use: 'deployRecipe',
      name: '',
      program: '/var/www/shop',
      recipe: {
        project: 'shop',
        environment: 'Production',
        server: 'web-1',
        repository: null,
        healthCheckUrl: null,
        commands: [],
        processes: [{ kind: 'worker', name: 'queue', command: 'php artisan queue:work', schedule: null }],
      },
    });
    expect(lines(s.options()?.detail)).toEqual([
      'In:',
      '"/var/www/shop"',
      '',
      'Keeps running:',
      'queue: "php artisan queue:work"',
    ]);
  });

  it('lists a deploy recipe’s smoke checks line by line, hidden characters escaped (review of #404)', async () => {
    const s = setup();
    await s.ask({
      use: 'deployRecipe',
      name: '',
      program: '/var/www/shop',
      recipe: {
        project: 'shop',
        environment: 'Production',
        server: 'web-1',
        repository: null,
        healthCheckUrl: null,
        commands: [],
        smoke: [
          { kind: 'sql', name: 'Users table answers', text: 'select count(*)\nfrom users' },
          { kind: 'code', name: 'Q\u202Eueue', text: "exec('rm -rf /');\u200B\nreturn 1;" },
        ],
      },
    });
    expect(lines(s.options()?.detail)).toEqual([
      'In:',
      '"/var/www/shop"',
      '',
      'Checks after a deploy:',
      'Users table answers (SQL):',
      '  select count(*)',
      '  from users',
      'Q\\u{202E}ueue (PHP code):',
      "  exec('rm -rf /');\\u{200B}",
      '  return 1;',
    ]);
  });

  it('says the checks run after each deploy when the environment says so (2.38.0)', async () => {
    const s = setup();
    const recipe = {
      project: 'shop',
      environment: 'Production',
      server: 'web-1',
      repository: null,
      healthCheckUrl: null,
      commands: [],
      smoke: [{ kind: 'sql' as const, name: 'Users', text: 'select 1' }],
    };
    await s.ask({
      use: 'deployRecipe',
      name: '',
      program: '/var/www/shop',
      recipe: { ...recipe, smokeAfterDeploy: true },
    });
    expect(lines(s.options()?.detail).slice(3)).toEqual([
      'Checks after a deploy:',
      'Run after each deploy',
      'Users (SQL):',
      '  select 1',
    ]);
    await s.ask({
      use: 'deployRecipe',
      name: '',
      program: '/var/www/shop',
      recipe: { ...recipe, smokeAfterDeploy: false },
    });
    expect(lines(s.options()?.detail)).not.toContain('Run after each deploy');
  });

  it('shows a repository or health check URL with hidden characters escaped', async () => {
    const s = setup();
    await s.ask({
      use: 'deployRecipe',
      name: '',
      program: '/var/www/shop',
      recipe: {
        project: 'shop',
        environment: 'Production',
        server: 'web-1',
        repository: 'git@github.com:acme/sh\u202Eop.git',
        healthCheckUrl: 'https://shop.example.com/\u200Bup',
        commands: [],
      },
    });
    const detail = lines(s.options()?.detail);
    expect(detail).toContain('"git@github.com:acme/sh\\u{202E}op.git"');
    expect(detail).toContain('"https://shop.example.com/\\u{200B}up"');
  });

  it('hidden characters are shown escaped', async () => {
    const s = setup();
    await s.ask({ name: 'pg\u200Bdump\nrestore', program: '/tmp/\u202Eexe.sh  ' });
    expect(s.options()?.message).toContain('pg\\u{200B}dump\\u{000A}restore');
    expect(lines(s.options()?.detail)).toContain('"/tmp/\\u{202E}exe.sh\\u{0020}\\u{0020}"');
    await s.ask({ use: 'editor', name: '', program: '/usr/bin/vi', args: ['vi\u2066 {path}\r\nrm'] });
    expect(lines(s.options()?.detail)).toContain('"vi\\u{2066} {path}\\u{000D}\\u{000A}rm"');
    // eslint-disable-next-line no-control-regex -- control characters are exactly what must not be there
    const hidden = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2066-\u2069\uFEFF]/u;
    for (const { options } of s.shown)
      expect(`${options.message}${options.detail ?? ''}`).not.toMatch(hidden);
  });

  it('answers not confirmed without showing anything when the core already cancelled', async () => {
    const s = setup(0);
    expect(await s.ask({}, AbortSignal.abort())).toEqual({ confirmed: false });
    expect(s.show).not.toHaveBeenCalled();
  });
});

describe('serveMainRpc: main.confirmProgram', () => {
  const secrets = createSecretService(
    { isEncryptionAvailable: () => false, getSelectedStorageBackend: () => 'unknown' } as never,
    'linux',
  );
  const noWindows = { windowById: () => null, focusedWindow: () => null, anyWindow: () => null };

  it('answers what the user chose', async () => {
    const [coreSide, mainSide] = createMemoryPair();
    const box = { show: () => Promise.resolve({ response: 0 }) };
    const confirmProgram = createProgramConfirmer({ ...noWindows, box });
    const stop = serveMainRpc(mainSide, secrets, { ledger: () => [] }, undefined, confirmProgram);
    const main = createMainClient(coreSide);
    expect(await main.main.confirmProgram(params())).toEqual({ confirmed: true });
    main.close();
    stop();
  });

  it('answers UNSUPPORTED without a program confirmer, so nothing is approved', async () => {
    const [coreSide, mainSide] = createMemoryPair();
    const stop = serveMainRpc(mainSide, secrets, { ledger: () => [] });
    const main = createMainClient(coreSide);
    await expect(main.main.confirmProgram(params())).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    main.close();
    stop();
  });
});

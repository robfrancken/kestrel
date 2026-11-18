import type { SitesProjectSection } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import {
  argvText,
  formErrors,
  fromForm,
  parseArgv,
  personalRun,
  processKeyProblem,
  toForm,
} from '../composables/recipe-form';

// WP 13.12b (local sites design §4.3, §10.1): the Recipe tab's form and the project file's `sites` section. Saving keeps
// what the form doesn't edit (unknown keys at every level), a command's tokens edit as one line and come back as the
// same list, and validation is the contract's own schema, reported per field under the field's path.

const section: SitesProjectSection = {
  php: '^8.3',
  node: '^22',
  docroot: 'public',
  processes: {
    web: { run: ['{php}', 'artisan', 'serve', '--host=127.0.0.1', '--port={port}'], port: true },
    vite: { run: ['{pm}', 'run', 'dev', '--', '--port={port}', '--strictPort'], port: true, note: 'kept' },
    horizon: { run: ['{php}', 'artisan', 'horizon'], start: 'manual' },
    queue: null,
  },
  services: { compose: 'compose.yaml', start: ['mysql', 'redis', 'mailpit'], profiles: ['kept'] },
  branch: {
    database: 'seed',
    setup: [['{php}', 'artisan', 'storage:link']],
    build: [['{pm}', 'run', 'build']],
    env: { MAIL_MAILER: 'smtp', QUEUE_CONNECTION: 'sync' },
    later: true,
  },
  future: { kept: 1 },
};

describe('a command as text', () => {
  it('writes plain tokens bare and quotes the rest, so the text splits back into the same tokens', () => {
    const argv = ['{php}', 'artisan', 'tinker', '--execute=echo "hi there";', "it's", ''];
    const text = argvText(argv);
    expect(text).toBe(`{php} artisan tinker '--execute=echo "hi there";' 'it'\\''s' ''`);
    expect(parseArgv(text)).toEqual(argv);
  });

  it('splits what a person types: spaces, single and double quotes, and backslashes', () => {
    expect(parseArgv('  npm run dev -- --port={port}  ')).toEqual([
      'npm',
      'run',
      'dev',
      '--',
      '--port={port}',
    ]);
    expect(parseArgv(`php -r "echo \\"a b\\";" 'c d' e\\ f`)).toEqual([
      'php',
      '-r',
      'echo "a b";',
      'c d',
      'e f',
    ]);
    expect(parseArgv('')).toEqual([]);
    expect(parseArgv('php "open')).toBeNull();
    expect(parseArgv("php 'open")).toBeNull();
  });
});

describe('the recipe form', () => {
  it('round-trips a section, keeping keys it does not edit at every level', () => {
    expect(fromForm(toForm(section), section)).toEqual(section);
  });

  it('starts empty without a section, and an untouched empty form writes an empty section', () => {
    const form = toForm(null);
    expect(form.processes).toEqual([]);
    expect(fromForm(form, null)).toEqual({});
  });

  it('edits a command as one line of tokens', () => {
    const form = toForm(section);
    const horizon = form.processes.find((row) => row.key === 'horizon');
    expect(horizon?.run).toBe('{php} artisan horizon');
    if (horizon) horizon.run = '{php} artisan horizon --environment=local';
    expect(fromForm(form, section).processes?.['horizon']).toEqual({
      run: ['{php}', 'artisan', 'horizon', '--environment=local'],
      start: 'manual',
    });
  });

  it('turns a process on with the site, drops its port, and adds a new one', () => {
    const form = toForm(section);
    const rows = Object.fromEntries(form.processes.map((row) => [row.key, row]));
    rows['horizon']!.manual = false;
    rows['vite']!.port = false;
    form.processes.push({
      key: 'reverb',
      run: '{php} artisan reverb:start',
      port: false,
      manual: true,
      removed: false,
    });
    const processes = fromForm(form, section).processes;
    expect(processes?.['horizon']).toEqual({ run: ['{php}', 'artisan', 'horizon'] });
    expect(processes?.['vite']).toEqual({ run: section.processes?.['vite']?.run, note: 'kept' });
    expect(processes?.['reverb']).toEqual({ run: ['{php}', 'artisan', 'reverb:start'], start: 'manual' });
  });

  it('writes null for a removed detected process, and leaves out a deleted row', () => {
    const form = toForm(section);
    expect(form.processes.find((row) => row.key === 'queue')?.removed).toBe(true);
    form.processes = form.processes.filter((row) => row.key !== 'horizon');
    const web = form.processes.find((row) => row.key === 'web');
    if (web) web.removed = true;
    const processes = fromForm(form, section).processes ?? {};
    expect(processes['web']).toBeNull();
    expect(processes['queue']).toBeNull();
    expect('horizon' in processes).toBe(false);
  });

  it('writes services and branch lists one entry each, dropping blanks, and env rows as keys', () => {
    const form = toForm(section);
    form.start = 'mysql,  redis\n';
    form.setup = '{php} artisan storage:link\n\n  \n{php} artisan db:seed --class=DemoSeeder';
    form.build = '';
    form.database = '';
    form.env = [...form.env, { key: 'APP_DEBUG', value: 'true' }];
    const saved = fromForm(form, section);
    expect(saved.services).toEqual({
      compose: 'compose.yaml',
      start: ['mysql', 'redis'],
      profiles: ['kept'],
    });
    expect(saved.branch).toEqual({
      setup: [
        ['{php}', 'artisan', 'storage:link'],
        ['{php}', 'artisan', 'db:seed', '--class=DemoSeeder'],
      ],
      build: [],
      env: { MAIL_MAILER: 'smtp', QUEUE_CONNECTION: 'sync', APP_DEBUG: 'true' },
      later: true,
    });
  });

  it('leaves out blank fields, so they default from detection', () => {
    const form = toForm(section);
    form.php = ' ';
    form.node = '';
    form.docroot = '';
    form.compose = '';
    const saved = fromForm(form, section);
    expect('php' in saved || 'node' in saved || 'docroot' in saved).toBe(false);
    expect(saved.services).toEqual({ start: ['mysql', 'redis', 'mailpit'], profiles: ['kept'] });
  });
});

describe('the form’s errors', () => {
  it('has none for a valid section', () => {
    expect(formErrors(toForm(section), section)).toEqual({});
  });

  it('names each invalid entry by its path', () => {
    const form = toForm(section);
    const rows = Object.fromEntries(form.processes.map((row) => [row.key, row]));
    rows['web']!.run = '-x serve';
    rows['vite']!.run = '';
    rows['horizon']!.run = '{php} "artisan';
    form.php = 'latest';
    form.docroot = '../public';
    form.compose = '.env';
    form.start = 'mysql -redis';
    form.setup = '/usr/bin/env php';
    form.env = [{ key: 'STRIPE_SECRET', value: 'x' }];
    expect(formErrors(form, section)).toEqual({
      'processes.web.run': 'sites.recipe.invalid.run',
      'processes.vite.run': 'sites.recipe.invalid.run',
      'processes.horizon.run': 'sites.recipe.invalid.quote',
      php: 'sites.recipe.invalid.constraint',
      docroot: 'sites.recipe.invalid.path',
      'services.compose': 'sites.recipe.invalid.compose',
      'services.start': 'sites.recipe.invalid.services',
      'branch.setup': 'sites.recipe.invalid.commands',
      'branch.env.STRIPE_SECRET': 'sites.recipe.invalid.envKey',
    });
  });

  it('puts what no field shows on the section, such as a forbidden key the file already had', () => {
    const base: SitesProjectSection = { ...section, branch: { ...section.branch, password: 'x' } };
    expect(formErrors(toForm(base), base)).toEqual({ section: 'sites.recipe.invalid.section' });
  });
});

describe('a new process’s name', () => {
  it('follows the key rule, is not reserved and is not taken', () => {
    expect(processKeyProblem('reverb', ['web'])).toBeNull();
    expect(processKeyProblem('Reverb', [])).toBe('pattern');
    expect(processKeyProblem('', [])).toBe('pattern');
    expect(processKeyProblem('app', [])).toBe('reserved');
    expect(processKeyProblem('task-vendor', [])).toBe('reserved');
    expect(processKeyProblem('web', ['web'])).toBe('taken');
  });
});

describe('a personal process’s command', () => {
  it('comes back as tokens from the lines main’s box shows', () => {
    const commands = ['horizon: {php} artisan horizon', "tail: tail -f 'storage/logs/my log.txt'"];
    expect(personalRun(commands, 'tail')).toEqual(['tail', '-f', 'storage/logs/my log.txt']);
    expect(personalRun(commands, 'web')).toBeNull();
  });
});

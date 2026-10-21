import { describe, expect, it } from 'vitest';

import { branchRecipe, commandLine } from '#core/applets/sites/branches/recipe';

// Local sites design §4.3 and D8: the project file's `sites.branch`, the part of the recipe a branch run uses. It is
// team-shared and committed, so the core validates it before anything in it runs.

const file = (branch: unknown) => ({ version: 1 as const, environments: [], sites: { php: '^8.3', branch } });

describe('the branch recipe', () => {
  it('is empty without a sites section', () => {
    expect(branchRecipe(null)).toEqual({ database: null, setup: [], build: [], env: {} });
    expect(branchRecipe({ version: 1, environments: [] })).toEqual({
      database: null,
      setup: [],
      build: [],
      env: {},
    });
  });

  it('reads the database mode, the setup and build commands and the env', () => {
    expect(
      branchRecipe(
        file({
          database: 'migrate',
          setup: [['{php}', 'artisan', 'storage:link']],
          build: [['{pm}', 'run', 'build'], ['vendor/bin/pint', '--test']],
          env: { MAIL_MAILER: 'log', QUEUE_CONNECTION: 'sync' },
          later: 'kept, not read',
        }),
      ),
    ).toEqual({
      database: 'migrate',
      setup: [['{php}', 'artisan', 'storage:link']],
      build: [
        ['{pm}', 'run', 'build'],
        ['vendor/bin/pint', '--test'],
      ],
      env: { MAIL_MAILER: 'log', QUEUE_CONNECTION: 'sync' },
    });
  });

  it.each([
    ['an unknown database mode', { database: 'clone' }],
    ['a program that is an option', { setup: [['--version']] }],
    ['an absolute program', { setup: [['/usr/bin/env', 'php']] }],
    ['a program outside the checkout', { build: [['../evil.sh']] }],
    ['a NUL byte', { setup: [['php', 'a\0b']] }],
    ['too many tokens', { setup: [Array.from({ length: 65 }, () => 'x')] }],
    ['too many commands', { build: Array.from({ length: 21 }, () => ['true']) }],
    ['an empty command', { setup: [[]] }],
    ['a secret-looking env key', { env: { MAIL_PASSWORD: 'x' } }],
    ['an env key the run sets itself', { env: { DB_DATABASE: 'shop' } }],
    ['a lowercase env key', { env: { mail: 'x' } }],
    ['a multi-line env value', { env: { A: 'one\ntwo' } }],
    ['a branch that isn’t an object', ['seed']],
  ])('refuses %s, naming the project file', (_, branch) => {
    expect(() => branchRecipe(file(branch))).toThrow(/sites\.branch/);
  });
});

describe('command lines', () => {
  it('quotes each token as a POSIX shell would read it back', () => {
    expect(commandLine(['{php}', 'artisan', 'storage:link'])).toBe("'{php}' artisan storage:link");
    expect(commandLine(['echo', "it's", 'a b', ''])).toBe(`echo 'it'\\''s' 'a b' ''`);
  });
});

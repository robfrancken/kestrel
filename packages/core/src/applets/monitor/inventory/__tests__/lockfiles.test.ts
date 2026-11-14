import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { lockfileOf } from '../parse';
import { lockfilesIn, type LockfileFormat } from '../types';

// Monitor applet design §4.6 steps 1 and 2 and MON-21: each lockfile format parsed with its schema, its packages as
// OSV names them, dev ones marked, and whether the file names a source other than the public registry. A file that
// fails its schema is `unparsable`, and a name the contract refuses is dropped.

const FIXTURES = new URL('../../../../../test/monitor/fixtures/lockfiles/', import.meta.url);
/** A fixture by its lockfile's name: `.fixture` keeps dependency scanners off it (fixtures/README.md). */
const text = (name: string): string => readFileSync(new URL(`${name}.fixture`, FIXTURES), 'utf8');

/** The packages of a fixture as `name@version` with their flags. */
function read(format: LockfileFormat, fixture: string, file = fixture) {
  const parsed = lockfileOf(format, file, text(fixture));
  expect(parsed.state).toBe('ok');
  return Object.fromEntries(
    parsed.packages.map((pkg) => [
      `${pkg.name}@${pkg.version}`,
      { dev: pkg.dev, private: pkg.privateSource },
    ]),
  );
}
const ecosystems = (format: LockfileFormat, fixture: string) => [
  ...new Set(lockfileOf(format, fixture, text(fixture)).packages.map((pkg) => pkg.ecosystem)),
];

describe('Composer', () => {
  it('reads installed.json: its dev names, `v` dropped, Packagist’s only public, a control character refused', () => {
    expect(read('composerInstalled', 'installed.json')).toEqual({
      'acme/billing@dev-main': { dev: false, private: true },
      'acme/ui-kit@2.1.0': { dev: false, private: true },
      'guzzlehttp/guzzle@7.4.4': { dev: false, private: false },
      'laravel/framework@11.30.0': { dev: false, private: false },
      'phpunit/phpunit@11.4.3': { dev: true, private: false },
    });
    expect(ecosystems('composerInstalled', 'installed.json')).toEqual(['Packagist']);
  });

  it('reads composer.lock, packages-dev as dev, names in lower case', () => {
    expect(read('composerLock', 'composer.lock')).toEqual({
      'laravel/framework@10.48.22': { dev: false, private: false },
      'mockery/mockery@1.6.12': { dev: true, private: false },
      'monolog/monolog@3.7.0': { dev: false, private: false },
    });
  });

  it('reads Composer 1’s installed.json, a plain list', () => {
    const parsed = lockfileOf(
      'composerInstalled',
      'vendor/composer/installed.json',
      JSON.stringify([
        { name: 'a/b', version: '1.0.0', 'notification-url': 'https://packagist.org/downloads/' },
      ]),
    );
    expect(parsed.packages).toEqual([
      { ecosystem: 'Packagist', name: 'a/b', version: '1.0.0', dev: false, privateSource: false },
    ]);
  });
});

describe('npm', () => {
  it('reads package-lock.json v3: nested copies, aliases by their real name, links and workspaces left out', () => {
    expect(read('packageLock', 'package-lock.v3.json')).toEqual({
      '@acme/ui@3.0.0': { dev: false, private: true },
      'axios@1.6.0': { dev: false, private: false },
      'esbuild@0.19.12': { dev: true, private: false },
      'string-width@4.2.3': { dev: false, private: false },
      'vite@5.0.12': { dev: true, private: false },
    });
    expect(ecosystems('packageLock', 'package-lock.v3.json')).toEqual(['npm']);
  });

  it('reads package-lock.json v1’s nested dependencies; a git dependency is private', () => {
    expect(read('packageLock', 'package-lock.v1.json')).toEqual({
      'debug@4.1.1': { dev: true, private: false },
      'internal@github:acme/internal#abc123': { dev: false, private: true },
      'lodash@4.17.20': { dev: false, private: false },
      'mocha@8.0.0': { dev: true, private: false },
      'wrap-ansi@7.0.0': { dev: false, private: false },
    });
  });

  it('reads pnpm-lock.yaml v6: peers stripped, its dev flags, a tarball private', () => {
    expect(read('pnpmLock', 'pnpm-lock.v6.yaml')).toEqual({
      '@types/node@20.10.0': { dev: true, private: false },
      'axios@1.6.0': { dev: false, private: false },
      'thing@1.2.0': { dev: false, private: true },
      'vitest@1.0.4': { dev: true, private: false },
    });
  });

  it('reads pnpm-lock.yaml v9: dev is what only devDependencies reach through the snapshots', () => {
    expect(read('pnpmLock', 'pnpm-lock.v9.yaml')).toEqual({
      'js-tokens@4.0.0': { dev: false, private: false },
      'loose-envify@1.4.0': { dev: false, private: false },
      'private-thing@1.0.0': { dev: false, private: true },
      'react-dom@18.3.1': { dev: false, private: false },
      'react@18.3.1': { dev: false, private: false },
      'typescript@5.4.5': { dev: true, private: false },
    });
  });

  it('refuses YAML with custom tags or aliases, and a pnpm lockfile it doesn’t know', () => {
    for (const bad of [
      "lockfileVersion: '9.0'\npackages: !!js/function 'x'\n",
      "lockfileVersion: '9.0'\nimporters: &a {}\npackages: *a\n",
      "lockfileVersion: '5.4'\npackages: {}\n",
      'not: [valid',
    ])
      expect(lockfileOf('pnpmLock', 'pnpm-lock.yaml', bad).state).toBe('unparsable');
  });

  it('reads yarn.lock v1: an alias by its real name, another registry private', () => {
    expect(read('yarnLock', 'yarn.v1.lock')).toEqual({
      '@acme/secret@1.0.1': { dev: false, private: true },
      '@babel/code-frame@7.12.13': { dev: false, private: false },
      'lodash@4.17.20': { dev: false, private: false },
      'string-width@4.2.3': { dev: false, private: false },
    });
  });

  it('reads Berry’s yarn.lock: npm and its patches public, git private, the workspace left out', () => {
    expect(read('yarnLock', 'yarn.berry.lock')).toEqual({
      'internal@0.3.0': { dev: false, private: true },
      'lodash@4.17.21': { dev: false, private: false },
      'resolve@1.22.8': { dev: false, private: false },
    });
    expect(lockfileOf('yarnLock', 'yarn.lock', 'lodash@^4:\n  version "4"\n').state).toBe('unparsable');
  });
});

describe('Python', () => {
  it('reads poetry.lock: names as PyPI compares them, Poetry 2’s groups, another index private', () => {
    expect(read('poetryLock', 'poetry.lock')).toEqual({
      'acme-internal-tools@0.4.0': { dev: false, private: true },
      'django@4.2.1': { dev: false, private: false },
      'pytest@7.3.1': { dev: true, private: false },
      'requests@2.31.0': { dev: false, private: false },
    });
    expect(ecosystems('poetryLock', 'poetry.lock')).toEqual(['PyPI']);
  });

  it('reads Pipfile.lock: develop as dev, an entry without an index private when another source exists', () => {
    expect(read('pipfileLock', 'Pipfile.lock')).toEqual({
      'acme-auth@1.0.0': { dev: false, private: true },
      'black@23.1.0': { dev: true, private: false },
      'flask@2.2.2': { dev: false, private: false },
      'loose@3.0.0': { dev: false, private: true },
    });
  });

  it('reads pinned requirements only; another index makes the file private, its name dev', () => {
    expect(read('requirements', 'requirements.txt')).toEqual({
      'django@4.2.1': { dev: false, private: false },
      'pillow@10.0.0': { dev: false, private: false },
      'requests@2.31.0': { dev: false, private: false },
    });
    expect(read('requirements', 'requirements-dev.txt')).toEqual({
      'acme-sdk@2.0.0': { dev: true, private: true },
      'pytest@7.3.1': { dev: true, private: true },
    });
  });
});

describe('RubyGems, Go and crates.io', () => {
  it('reads Gemfile.lock: platform gems once, GIT, PATH and another remote private', () => {
    expect(read('gemfileLock', 'Gemfile.lock')).toEqual({
      'acme-secret@3.0.0': { dev: false, private: true },
      'actionpack@7.0.4': { dev: false, private: false },
      'billing@1.0.0': { dev: false, private: true },
      'internal-gem@0.1.0': { dev: false, private: true },
      'nokogiri@1.13.10': { dev: false, private: false },
      'rack@2.2.4': { dev: false, private: false },
    });
  });

  it('reads go.mod: versions without `v`, a replacement by a module used, one by a folder private', () => {
    expect(read('goMod', 'go.mod')).toEqual({
      'example.com/internal/lib@0.0.0-20240101000000-abcdef123456': { dev: false, private: true },
      'github.com/fork/thing@1.0.1': { dev: false, private: false },
      'github.com/gin-gonic/gin@1.9.0': { dev: false, private: false },
      'github.com/stretchr/testify@1.8.4': { dev: false, private: false },
      'golang.org/x/net@0.17.0': { dev: false, private: false },
    });
  });

  it('keeps a Go module on a host of its own private: its path names the host', () => {
    const parsed = lockfileOf(
      'goMod',
      'go.mod',
      [
        'module example.com/shop',
        'require (',
        '\tgit.corp.acme.internal/platform/auth v1.4.2',
        '\tgithub.com/gin-gonic/gin v1.9.0',
        ')',
        'replace github.com/acme/fork => code.acme.internal/fork v1.0.0',
        'require github.com/acme/fork v1.0.0',
      ].join('\n'),
    );
    expect(parsed.packages.map((pkg) => [pkg.name, pkg.privateSource])).toEqual([
      ['code.acme.internal/fork', true],
      ['git.corp.acme.internal/platform/auth', true],
      ['github.com/gin-gonic/gin', false],
    ]);
  });

  it('reads Cargo.lock: the project’s own crate left out, git private', () => {
    expect(read('cargoLock', 'Cargo.lock')).toEqual({
      'internal@0.2.0': { dev: false, private: true },
      'serde@1.0.190': { dev: false, private: false },
      'time@0.3.20': { dev: false, private: false },
    });
    expect(ecosystems('cargoLock', 'Cargo.lock')).toEqual(['crates.io']);
  });
});

describe('hostile lockfiles (security review)', () => {
  it('never lets a TOML table name reach a prototype', () => {
    const poetry = [
      '[[package]]',
      'name = "x"',
      'version = "1.0"',
      '[package.__proto__]',
      'polluted = "yes"',
      '[package.constructor]',
      'toString = "x"',
    ].join('\n');
    expect(lockfileOf('poetryLock', 'poetry.lock', poetry).packages.map((pkg) => pkg.name)).toEqual(['x']);
    expect(Object.getOwnPropertyNames(Object.prototype)).not.toContain('polluted');
    expect(typeof Object.prototype.toString).toBe('function');
  });

  it('reads a megabyte of hostile lines in linear time', () => {
    const spaces = ' '.repeat(1_000_000);
    const hostile: [LockfileFormat, string, string][] = [
      ['goMod', 'go.mod', `module x\n${'//'.repeat(500_000)}\rx\nrequire${spaces}\rx`],
      ['yarnLock', 'yarn.lock', `# yarn lockfile v1\na@1:\n  version${spaces}\r`],
      ['requirements', 'requirements.txt', `a${spaces}b\n${' #'.repeat(500_000)}\u2028x`],
      ['poetryLock', 'poetry.lock', `[[package]]\n${`a = "x${' '.repeat(4_080)}y"\n`.repeat(256)}`],
    ];
    for (const [format, file, text] of hostile) {
      const started = performance.now();
      lockfileOf(format, file, text);
      expect(performance.now() - started, format).toBeLessThan(1000);
    }
  });
});

describe('the files a folder holds', () => {
  it('reads installed.json instead of composer.lock, requirements files after Pipfile.lock, in MON-21’s order', () => {
    const present = new Set([
      'Cargo.lock',
      'composer.lock',
      'vendor/composer/installed.json',
      'requirements.txt',
      'requirements-dev.txt',
      'package-lock.json',
      'Pipfile.lock',
      '.env',
      'auth.json',
    ]);
    expect(lockfilesIn(present).map((f) => f.file)).toEqual([
      'vendor/composer/installed.json',
      'package-lock.json',
      'Pipfile.lock',
      'requirements-dev.txt',
      'requirements.txt',
      'Cargo.lock',
    ]);
  });

  it('drops the credentials and query of a URL version, which a window would show', () => {
    const lock = JSON.stringify({
      lockfileVersion: 1,
      dependencies: {
        internal: { version: 'git+https://ci:hunter2@git.acme.example/internal.git?token=abc#0123abc' },
        scp: { version: 'git@git.acme.example:acme/x.git' },
      },
    });
    const parsed = lockfileOf('packageLock', 'package-lock.json', lock);
    expect(parsed.packages.map((pkg) => pkg.version)).toEqual([
      'git+https://git.acme.example/internal.git#0123abc',
    ]);
    expect(JSON.stringify(parsed)).not.toMatch(/hunter2|token=|git@/);
  });

  it('calls a file its schema refuses unparsable, with no packages', () => {
    for (const format of ['composerInstalled', 'composerLock', 'packageLock', 'pipfileLock'] as const)
      expect(lockfileOf(format, 'x', '{"not":"it"}')).toMatchObject({ state: 'unparsable', packages: [] });
    expect(lockfileOf('packageLock', 'x', '{ broken').state).toBe('unparsable');
    expect(lockfileOf('goMod', 'go.mod', 'require x v1').state).toBe('unparsable');
    expect(lockfileOf('cargoLock', 'Cargo.lock', 'version = 3\n').state).toBe('unparsable');
  });
});

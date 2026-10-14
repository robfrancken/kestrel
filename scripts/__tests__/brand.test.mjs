import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  appletNamePattern,
  brandPattern,
  changedLines,
  fillPlaceholders,
  findBrandMentions,
  findReaderFileProblems,
  renameBrand,
} from '../brand.mjs';

const brand = { name: 'Acme Tools', executableName: 'acme-tools' };

/** @param {Record<string, string | null>} contents */
function check(contents) {
  return findBrandMentions({ files: Object.keys(contents), read: (file) => contents[file] ?? null, brand });
}

describe('brandPattern', () => {
  it.each(['Acme Tools', 'acme tools', 'ACME-TOOLS', 'acme_tools', 'AcmeTools', 'Welcome to Acme Tools.'])(
    'matches %s',
    (text) => expect(brandPattern(brand).test(text)).toBe(true),
  );

  it.each(['Acme Toolsmith', 'MyAcme Tools', 'Acme', 'tools'])('ignores %s', (text) =>
    expect(brandPattern(brand).test(text)).toBe(false),
  );

  it('escapes regex characters in the name', () => {
    const pattern = brandPattern({ name: 'C++ Kit', executableName: 'cpp-kit' });
    expect(pattern.test('Open C++ Kit')).toBe(true);
    expect(pattern.test('Open CCC Kit')).toBe(false);
  });
});

describe('findBrandMentions', () => {
  it('reports each offending line in code, locale and Markdown files', () => {
    expect(
      check({
        'src/a.ts': "const title = 'Acme Tools';\nconst ok = 1;",
        'src/locales/en.json': '{ "title": "{brand} Database" }',
        'docs/site/index.md': '# Acme Tools\n\n{brand} is free.',
      }),
    ).toEqual([
      { file: 'src/a.ts', line: 1, text: "const title = 'Acme Tools';" },
      { file: 'docs/site/index.md', line: 1, text: '# Acme Tools' },
    ]);
  });

  it('allows the brand file, the licence and the changelog', () => {
    expect(
      check({
        'packages/brand/brand.json': '{ "name": "Acme Tools" }',
        LICENSE: 'Copyright Acme Tools contributors',
        'CHANGELOG.md': '## Acme Tools 1.0',
      }),
    ).toEqual([]);
  });

  it('allows the names in the reader-facing files', () => {
    expect(
      check({ 'README.md': '# Acme Tools', 'SECURITY.md': 'Acme Tools takes security seriously.' }),
    ).toEqual([]);
  });

  it('reports a file whose path names the product, and skips unreadable files', () => {
    expect(check({ 'docs/acme-tools-logo.png': null })).toEqual([
      { file: 'docs/acme-tools-logo.png', line: 0, text: '(file path)' },
    ]);
  });

  it("ignores the project's own repository and documentation URLs, but not other mentions on the line", () => {
    const named = {
      ...brand,
      executableName: 'acme',
      name: 'Acme',
      website: 'https://github.com/someone/acme',
    };
    const contents = {
      'docs/site/index.md': [
        'See https://github.com/someone/acme/issues and https://someone.github.io/acme/install.',
        'git clone https://github.com/someone/acme.git',
        'Acme lives at https://github.com/someone/acme.',
        'A fork: https://github.com/other/acme',
      ].join('\n'),
    };
    expect(
      findBrandMentions({
        files: Object.keys(contents),
        read: (file) => contents[file] ?? null,
        brand: named,
      }),
    ).toEqual([
      { file: 'docs/site/index.md', line: 3, text: 'Acme lives at https://github.com/someone/acme.' },
      { file: 'docs/site/index.md', line: 4, text: 'A fork: https://github.com/other/acme' },
    ]);
  });
});

describe('applet names', () => {
  const withApplets = {
    ...brand,
    applets: {
      database: { name: 'Gizmo', descriptor: 'Databases' },
      code: { name: 'Widget', descriptor: 'Run code' },
    },
  };

  it.each(['Gizmo', '{brand} Gizmo', "Gizmo's tabs", 'Widget · Run code'])('matches %s', (text) =>
    expect(appletNamePattern(withApplets)?.test(text)).toBe(true),
  );

  it.each(['gizmo', 'GIZMO', 'Gizmos', 'MyWidget', 'database'])(
    'ignores %s (whole words, case-sensitive)',
    (text) => expect(appletNamePattern(withApplets)?.test(text)).toBe(false),
  );

  it('is null without applets', () => {
    expect(appletNamePattern(brand)).toBeNull();
  });

  it('reports applet names outside the allowed files, in content and paths', () => {
    const contents = {
      'packages/brand/brand.json': '{ "applets": { "database": { "name": "Gizmo" } } }',
      'CHANGELOG.md': '## Gizmo 1.0',
      'docs/site/index.md': '{brand} starts with {applet.database}.\nTry Widget.',
      'src/applets/database/applet.ts': "id: 'database'",
      'docs/gizmo-guide.md': 'lowercase is fine',
      'docs/Gizmo.png': null,
    };
    expect(
      findBrandMentions({
        files: Object.keys(contents),
        read: (file) => contents[file] ?? null,
        brand: withApplets,
      }),
    ).toEqual([
      { file: 'docs/site/index.md', line: 2, text: 'Try Widget.' },
      { file: 'docs/Gizmo.png', line: 0, text: '(file path)' },
    ]);
  });
});

const acme = {
  name: 'Acme Tools',
  executableName: 'acme-tools',
  website: 'https://github.com/someone/acme-tools',
  applets: {
    database: { name: 'Gizmo', descriptor: 'Databases' },
    code: { name: 'Widget', descriptor: 'Run code' },
  },
};

describe('fillPlaceholders', () => {
  it('fills the product, applet name, descriptor and title placeholders', () => {
    expect(
      fillPlaceholders(
        '# {brand}\n{brand} starts with {applet.database} ({applet.database.descriptor}), then {applet.code.title}.',
        acme,
      ),
    ).toBe('# Acme Tools\nAcme Tools starts with Gizmo (Databases), then Widget · Run code.');
  });
});

describe('findReaderFileProblems', () => {
  /** @param {Record<string, string | null>} contents */
  const problems = (contents) =>
    findReaderFileProblems({
      files: Object.keys(contents),
      read: (file) => contents[file] ?? null,
      brand: acme,
    });

  it('passes reader files that name the current product and hold no placeholder', () => {
    expect(problems({ 'README.md': '# Acme Tools\n\nGizmo is first.' })).toEqual([]);
  });

  it('reports each line that still holds a placeholder', () => {
    expect(
      problems({ 'README.md': '# Acme Tools\n{brand} starts with {applet.database}.\nTry {applet.nope}.' }),
    ).toEqual([
      { file: 'README.md', line: 2, text: '{brand} starts with {applet.database}.' },
      { file: 'README.md', line: 3, text: 'Try {applet.nope}.' },
    ]);
  });

  it("reports a reader file that doesn't name the current product, not counting the project's URLs", () => {
    expect(
      problems({
        'README.md': '# Old Name\n\nhttps://github.com/someone/acme-tools/issues',
        'SECURITY.md': 'acme tools takes security seriously.',
      }),
    ).toEqual([{ file: 'README.md', line: 0, text: "doesn't name Acme Tools" }]);
  });

  it('reports a listed reader file that is missing', () => {
    expect(problems({ 'docs/gone.md': null })).toEqual([
      {
        file: 'docs/gone.md',
        line: 0,
        text: 'missing: remove it from BRAND_READER_FILES in scripts/brand.mjs',
      },
    ]);
  });
});

describe('renameBrand', () => {
  const zeta = {
    ...acme,
    name: 'Zeta',
    executableName: 'zeta',
    applets: { ...acme.applets, database: { name: 'Sprocket', descriptor: 'Data' } },
  };

  it('rewrites the product name, executable name, applet names and descriptors as whole, same-case words', () => {
    expect(
      renameBrand(
        [
          '# Acme Tools',
          'Install it with `brew install acme-tools`.',
          '| **Acme Tools Gizmo** | Databases: a database client |',
          'Gizmo · Databases and Widget · Run code',
          'Unchanged: Gizmos, Acme Toolsmith, gizmo, databases, Widget.',
        ].join('\n'),
        acme,
        zeta,
      ),
    ).toBe(
      [
        '# Zeta',
        'Install it with `brew install zeta`.',
        '| **Zeta Sprocket** | Data: a database client |',
        'Sprocket · Data and Widget · Run code',
        'Unchanged: Gizmos, Acme Toolsmith, gizmo, databases, Widget.',
      ].join('\n'),
    );
  });

  it("leaves the project's own repository and documentation URLs alone", () => {
    expect(
      renameBrand(
        'Acme Tools lives at https://github.com/someone/acme-tools, docs at https://someone.github.io/acme-tools/install.',
        acme,
        zeta,
      ),
    ).toBe(
      'Zeta lives at https://github.com/someone/acme-tools, docs at https://someone.github.io/acme-tools/install.',
    );
  });

  it('swaps two names in one pass', () => {
    const swapped = {
      ...acme,
      applets: { database: acme.applets.code, code: acme.applets.database },
    };
    expect(renameBrand('Gizmo, then Widget', acme, swapped)).toBe('Widget, then Gizmo');
  });

  it('fills any placeholder with the new names', () => {
    expect(renameBrand('{brand} starts with {applet.database}.', acme, zeta)).toBe(
      'Zeta starts with Sprocket.',
    );
  });

  it('changes nothing when the names are the same', () => {
    const text = 'Acme Tools starts with Gizmo (Databases).';
    expect(renameBrand(text, acme, acme)).toBe(text);
  });
});

describe('changedLines', () => {
  it('lists the lines that differ, keeping Windows line endings out of the text', () => {
    expect(changedLines('# Acme Tools\r\nsame\r\nAcme Tools again', '# Zeta\r\nsame\r\nZeta again')).toEqual([
      { line: 1, before: '# Acme Tools', after: '# Zeta' },
      { line: 3, before: 'Acme Tools again', after: 'Zeta again' },
    ]);
  });
});

describe('pnpm brand:rename', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const script = path.join(root, 'scripts/rename-brand.mjs');
  const current = JSON.parse(readFileSync(path.join(root, 'packages/brand/brand.json'), 'utf8'));
  /** @param {string[]} args */
  const run = (args) =>
    execFileSync(process.execPath, [script, ...args], { encoding: 'utf8', stdio: 'pipe' });
  /** @param {(dir: string) => void} body */
  const inTempDir = (body) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'brand-rename-'));
    try {
      body(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it('has nothing to do when the reader files match brand.json', () => {
    expect(run(['--dry-run', '--from', path.join(root, 'packages/brand/brand.json')])).toMatch(
      /Nothing to rename/,
    );
  });

  it('prints what it would change from an old brand.json, and writes nothing with --dry-run', () => {
    inTempDir((dir) => {
      // Pretend the database applet's descriptor used to be "SQLite", which the README names.
      const old = structuredClone(current);
      old.applets.database.descriptor = 'SQLite';
      const from = path.join(dir, 'old-brand.json');
      writeFileSync(from, JSON.stringify(old));
      const readme = readFileSync(path.join(root, 'README.md'), 'utf8');

      const output = run(['--dry-run', '--from', from]);

      expect(output).toMatch(/^README\.md:\d+$/m);
      expect(output).toContain(`+ `);
      expect(output).toMatch(/Would rewrite \d+ files?\./);
      expect(readFileSync(path.join(root, 'README.md'), 'utf8')).toBe(readme);
    });
  });

  it('fails with usage help on an unknown option', () => {
    expect(() => run(['--form', 'old.json'])).toThrow(/Usage: pnpm brand:rename/);
  });

  it('fails when the old brand.json is invalid', () => {
    inTempDir((dir) => {
      const from = path.join(dir, 'old-brand.json');
      writeFileSync(from, JSON.stringify({ name: 'Old' }));
      expect(() => run(['--dry-run', '--from', from])).toThrow(/"appId" must be a non-empty string/);
    });
  });
});

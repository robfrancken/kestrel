import { describe, expect, it } from 'vitest';

import { appletNamePattern, brandPattern, findBrandMentions } from '../brand.mjs';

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
        'README.md': '# Acme Tools\n\n{brand} is free.',
      }),
    ).toEqual([
      { file: 'src/a.ts', line: 1, text: "const title = 'Acme Tools';" },
      { file: 'README.md', line: 1, text: '# Acme Tools' },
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
      'README.md': [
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
      { file: 'README.md', line: 3, text: 'Acme lives at https://github.com/someone/acme.' },
      { file: 'README.md', line: 4, text: 'A fork: https://github.com/other/acme' },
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
      'README.md': '{brand} starts with {applet.database}.\nTry Widget.',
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
      { file: 'README.md', line: 2, text: 'Try Widget.' },
      { file: 'docs/Gizmo.png', line: 0, text: '(file path)' },
    ]);
  });
});

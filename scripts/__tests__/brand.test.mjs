import { describe, expect, it } from 'vitest';

import { brandPattern, findBrandMentions } from '../brand.mjs';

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
});

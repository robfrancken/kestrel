import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  BUNDLED_WORKS,
  bundledWorkProblems,
  findDisallowed,
  FONT_LICENSES,
  FONT_PACKAGES,
  isLicenseAllowed,
} from '../licenses.mjs';

describe('isLicenseAllowed (spec 04 §7)', () => {
  it.each([
    ['MIT', true],
    ['(MIT OR GPL-3.0)', true],
    ['Apache-2.0 AND MIT', true],
    ['GPL-3.0', false],
    ['LGPL-2.1-or-later', false],
    ['MIT AND GPL-2.0', false],
    ['UNKNOWN', false],
    ['', false],
  ])('%j → %s', (expression, allowed) => {
    expect(isLicenseAllowed(expression)).toBe(allowed);
  });
});

describe('findDisallowed', () => {
  const report = {
    MIT: [{ name: 'fine', versions: ['1.0.0'] }],
    'LGPL-2.1-or-later': [{ name: 'copyleft', versions: ['2.0.0'] }],
  };

  it('lists packages outside the policy', () => {
    expect(findDisallowed(report, {})).toEqual([
      { name: 'copyleft', versions: ['2.0.0'], license: 'LGPL-2.1-or-later' },
    ]);
  });

  it('skips approved exceptions', () => {
    expect(findDisallowed(report, { copyleft: 'approved by the maintainer' })).toEqual([]);
  });
});

describe('font licences (design language DL5)', () => {
  const fonts = {
    'OFL-1.1': [
      { name: '@fontsource-variable/geist', versions: ['5.3.0'] },
      { name: '@fontsource-variable/geist-mono', versions: ['5.3.0'] },
    ],
  };

  it('allows OFL-1.1 for the two Geist packages', () => {
    expect(FONT_LICENSES).toEqual(new Set(['OFL-1.1']));
    expect(Object.keys(FONT_PACKAGES).sort()).toEqual([
      '@fontsource-variable/geist',
      '@fontsource-variable/geist-mono',
    ]);
    expect(findDisallowed(fonts, {})).toEqual([]);
  });

  it('rejects OFL-1.1 for a package that is not a listed font package', () => {
    expect(findDisallowed({ 'OFL-1.1': [{ name: 'some-lib', versions: ['1.0.0'] }] }, {})).toEqual([
      { name: 'some-lib', versions: ['1.0.0'], license: 'OFL-1.1' },
    ]);
  });

  it('rejects a font package under a licence that is neither allowed nor a font licence', () => {
    const gpl = { 'GPL-3.0': [{ name: '@fontsource-variable/geist', versions: ['9.0.0'] }] };
    expect(findDisallowed(gpl, {})).toEqual([
      { name: '@fontsource-variable/geist', versions: ['9.0.0'], license: 'GPL-3.0' },
    ]);
  });

  it('allows an expression mixing OFL-1.1 with an allowed licence for a font package only', () => {
    const mixed = (/** @type {string} */ name) => ({ 'OFL-1.1 AND MIT': [{ name, versions: ['1.0.0'] }] });
    expect(findDisallowed(mixed('@fontsource-variable/geist'), {})).toEqual([]);
    expect(findDisallowed(mixed('some-lib'), {})).toHaveLength(1);
  });
});

describe('bundledWorkProblems (theming design §2 TH2, §10)', () => {
  const work = {
    name: 'Palette',
    license: 'MIT',
    notice: 'Copyright (c) 2020 Someone',
    url: 'https://example.com/palette',
    files: ['src/palette.ts'],
  };
  const header =
    "import x from 'y';\n\n// From Palette. Copyright (c) 2020 Someone. MIT licence.\nexport const a = 1;\n";
  const files = (/** @type {Record<string, string>} */ contents) => (/** @type {string} */ file) =>
    contents[file] ?? null;

  it('accepts a work whose files carry its notice in their header', () => {
    expect(bundledWorkProblems([work], files({ 'src/palette.ts': header }))).toEqual([]);
  });

  it('reports a licence outside the policy', () => {
    const problems = bundledWorkProblems(
      [{ ...work, license: 'GPL-3.0' }],
      files({ 'src/palette.ts': header }),
    );
    expect(problems).toEqual(['Palette: GPL-3.0 is outside the licence policy']);
  });

  it('reports a missing file', () => {
    expect(bundledWorkProblems([work], files({}))).toEqual(['Palette: src/palette.ts is missing']);
  });

  it('reports a header without the notice, even when the notice appears later', () => {
    const later = '// From Palette.\nexport const a = 1;\n// Copyright (c) 2020 Someone\n';
    expect(bundledWorkProblems([work], files({ 'src/palette.ts': later }))).toEqual([
      'Palette: src/palette.ts doesn\'t carry "Copyright (c) 2020 Someone" in its header comment',
    ]);
  });

  it('passes for the works bundled in this repository', () => {
    const root = fileURLToPath(new URL('../../', import.meta.url));
    const read = (/** @type {string} */ file) => {
      try {
        return readFileSync(path.join(root, file), 'utf8');
      } catch {
        return null;
      }
    };
    expect(BUNDLED_WORKS.map((w) => w.name)).toEqual(['Solarized', 'Nord', 'Dracula', 'VS Code themes']);
    expect(bundledWorkProblems(BUNDLED_WORKS, read)).toEqual([]);
  });
});

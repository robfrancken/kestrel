/** Runtime dependency licences allowed by spec 04-quality.md §7. */
export const ALLOWED_LICENSES = new Set([
  'MIT',
  'MIT-0',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  '0BSD',
  'CC0-1.0',
  'Unlicense',
  'BlueOak-1.0.0',
]);

/**
 * Production packages accepted despite their licence, with the reason. Every entry needs the maintainer's approval.
 * @type {Readonly<Record<string, string>>}
 */
export const PACKAGE_EXCEPTIONS = {};

/** Licences allowed for font files only (design-language DL5). */
export const FONT_LICENSES = new Set(['OFL-1.1']);

/**
 * Packages that ship nothing but font files, with the reason. A package with a FONT_LICENSES licence must be listed.
 * @type {Readonly<Record<string, string>>}
 */
export const FONT_PACKAGES = {
  '@fontsource-variable/geist': 'Geist, the UI font (design language DL5): woff2 files and CSS only',
  '@fontsource-variable/geist-mono':
    'Geist Mono, the code and data font (design language DL5): woff2 files and CSS only',
};

const WITH_FONT_LICENSES = new Set([...ALLOWED_LICENSES, ...FONT_LICENSES]);

/**
 * True when an SPDX expression is acceptable: some OR alternative whose AND terms are all allowed.
 * @param {string} expression e.g. "MIT", "(MIT OR Apache-2.0)", "Apache-2.0 AND MIT"
 * @param {ReadonlySet<string>} [allowed]
 */
export function isLicenseAllowed(expression, allowed = ALLOWED_LICENSES) {
  const flat = expression.replace(/[()]/g, ' ').trim();
  if (flat === '') return false;
  return flat
    .split(/\s+OR\s+/i)
    .some((alternative) => alternative.split(/\s+AND\s+/i).every((term) => allowed.has(term.trim())));
}

/**
 * Packages from `pnpm licenses list --prod --json` whose licence is outside the policy. A font licence (OFL-1.1) is
 * allowed only for the packages in `fonts`.
 * @param {Record<string, { name: string, versions: string[] }[]>} report
 * @param {Readonly<Record<string, string>>} [exceptions]
 * @param {Readonly<Record<string, string>>} [fonts]
 * @returns {{ name: string, versions: string[], license: string }[]}
 */
export function findDisallowed(report, exceptions = PACKAGE_EXCEPTIONS, fonts = FONT_PACKAGES) {
  /** @type {{ name: string, versions: string[], license: string }[]} */
  const problems = [];
  for (const [license, packages] of Object.entries(report)) {
    if (isLicenseAllowed(license)) continue;
    const fontLicense = isLicenseAllowed(license, WITH_FONT_LICENSES);
    for (const pkg of packages) {
      if (Object.hasOwn(exceptions, pkg.name)) continue;
      if (fontLicense && Object.hasOwn(fonts, pkg.name)) continue;
      problems.push({ name: pkg.name, versions: pkg.versions, license });
    }
  }
  return problems.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * @typedef {{ name: string, license: string, notice: string, url: string, files: string[] }} BundledWork
 */

/**
 * Third-party works copied into the source, not installed from npm (theming design §2 TH2, §10). Each file carries
 * `notice` in a header comment; `notice` is the copyright line of the work's LICENSE as published upstream.
 * @type {readonly BundledWork[]}
 */
export const BUNDLED_WORKS = [
  {
    name: 'Solarized',
    license: 'MIT',
    notice: 'Copyright (c) 2011 Ethan Schoonover',
    url: 'https://github.com/altercation/solarized',
    files: ['packages/ui-kit/src/themes/solarized-light.ts', 'packages/ui-kit/src/themes/solarized-dark.ts'],
  },
  {
    name: 'Nord',
    license: 'MIT',
    notice: 'Copyright (c) 2016-present Sven Greb <development@svengreb.de> (https://www.svengreb.de)',
    url: 'https://github.com/nordtheme/nord',
    files: ['packages/ui-kit/src/themes/nord.ts'],
  },
  {
    name: 'Dracula',
    license: 'MIT',
    notice: 'Copyright (c) 2023 Dracula Theme',
    url: 'https://github.com/dracula/dracula-theme',
    files: ['packages/ui-kit/src/themes/dracula.ts'],
  },
  {
    // Test fixtures only (the VS Code theme importer's tests); nothing of it ships.
    name: 'VS Code themes',
    license: 'MIT',
    notice: 'Copyright (c) 2015 - present Microsoft Corporation',
    url: 'https://github.com/microsoft/vscode',
    files: [
      'packages/core/test/themes/fixtures/vscode/NOTICE',
      'packages/core/test/themes/fixtures/vscode/dark_plus.json',
      'packages/core/test/themes/fixtures/vscode/dark_vs.json',
      'packages/core/test/themes/fixtures/vscode/light_plus.json',
      'packages/core/test/themes/fixtures/vscode/light_vs.json',
      'packages/core/test/themes/fixtures/vscode/solarized-light-color-theme.json',
    ],
  },
];

/**
 * What's wrong with the bundled works: a licence outside the policy, a missing file, or a file whose header comment
 * (everything before its first `export`) lacks the work's notice.
 * @param {readonly BundledWork[]} works
 * @param {(file: string) => string | null} readFile repository-relative path → contents, null when missing
 * @returns {string[]}
 */
export function bundledWorkProblems(works, readFile) {
  /** @type {string[]} */
  const problems = [];
  for (const work of works) {
    if (!isLicenseAllowed(work.license))
      problems.push(`${work.name}: ${work.license} is outside the licence policy`);
    for (const file of work.files) {
      const text = readFile(file);
      if (text === null) {
        problems.push(`${work.name}: ${file} is missing`);
        continue;
      }
      const exportAt = text.indexOf('export');
      const header = exportAt === -1 ? text : text.slice(0, exportAt);
      if (!header.includes(work.notice))
        problems.push(`${work.name}: ${file} doesn't carry "${work.notice}" in its header comment`);
    }
  }
  return problems;
}

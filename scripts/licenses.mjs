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
 * Packages from `pnpm licenses list --prod --json` whose licence is outside the policy.
 * @param {Record<string, { name: string, versions: string[] }[]>} report
 * @param {Readonly<Record<string, string>>} [exceptions]
 * @returns {{ name: string, versions: string[], license: string }[]}
 */
export function findDisallowed(report, exceptions = PACKAGE_EXCEPTIONS) {
  /** @type {{ name: string, versions: string[], license: string }[]} */
  const problems = [];
  for (const [license, packages] of Object.entries(report)) {
    if (isLicenseAllowed(license)) continue;
    for (const pkg of packages) {
      if (!Object.hasOwn(exceptions, pkg.name))
        problems.push({ name: pkg.name, versions: pkg.versions, license });
    }
  }
  return problems.sort((a, b) => a.name.localeCompare(b.name));
}

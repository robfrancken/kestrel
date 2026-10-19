import { withBrand } from '../packages/brand/src/index.ts';

/** Files allowed to name the product (suite foundation design §3.2). Repository-relative, forward slashes. */
export const BRAND_ALLOWED_FILES = new Set(['packages/brand/brand.json', 'LICENSE', 'CHANGELOG.md']);

/**
 * Files people read raw, on GitHub or in a checkout, so they use the real product and applet names instead of the
 * placeholders. `pnpm brand:check` makes sure they hold no placeholder and still name the current product, and
 * `pnpm brand:rename` rewrites them after `packages/brand/brand.json` changes. Files whose only placeholder tells
 * contributors to write one (AGENTS.md, packages/app/README.md, the pull request template) aren't listed, nor is
 * docs/site (its build fills the placeholders). e2e/manual-checks.yaml is the source of e2e/TRACEABILITY.md.
 */
export const BRAND_READER_FILES = new Set([
  'README.md',
  'ROADMAP.md',
  'CONTRIBUTING.md',
  'SECURITY.md',
  '.github/ISSUE_TEMPLATE/bug_report.yml',
  '.github/ISSUE_TEMPLATE/driver_request.yml',
  '.github/ISSUE_TEMPLATE/feature_request.yml',
  'packages/contracts/README.md',
  'packages/sql-editor/README.md',
  'packages/sql-tools/README.md',
  'packages/ui-kit/README.md',
  'docs/release.md',
  'docs/checkpoints/c2.md',
  'e2e/manual-checks.yaml',
  'e2e/TRACEABILITY.md',
]);

/**
 * Fills `{brand}`, `{applet.<id>}`, `{applet.<id>.descriptor}` and `{applet.<id>.title}`: @suite/brand's
 * `withBrand`, the same fill the app and the documentation site use. Throws on an applet id the brand doesn't list.
 */
export const fillPlaceholders = withBrand;

/** @param {string} text */
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Matches any of `alternatives` (regex source, tried in order) as a whole word: not inside a longer run of letters
 * and digits.
 * @param {string[]} alternatives
 * @param {string} [flags]
 */
const wholeWords = (alternatives, flags) =>
  new RegExp(`(?<![A-Za-z0-9])(?:${alternatives.join('|')})(?![A-Za-z0-9])`, flags);

/**
 * Case-insensitive whole-word patterns for the brand's name and executable name. Spaces in a name match any
 * run of whitespace, dashes or underscores, so "Acme Tools" also catches "acme-tools" and "Acme_Tools".
 * @param {{ name: string, executableName: string }} brand
 * @returns {RegExp}
 */
export function brandPattern(brand) {
  const terms = [...new Set([brand.name, brand.executableName])].map((term) =>
    term
      .trim()
      .split(/[\s_-]+/)
      .map(escapeRegExp)
      .join('[\\s_-]*'),
  );
  return wholeWords(terms, 'i');
}

/**
 * Case-sensitive whole-word pattern for the applet names in `brand.applets`, or null without any. Ids like
 * `database` stay allowed; only the display names are checked.
 * @param {{ applets?: Record<string, { name: string }> }} brand
 * @returns {RegExp | null}
 */
export function appletNamePattern(brand) {
  const names = Object.values(brand.applets ?? {})
    .map((applet) => applet.name.trim())
    .filter(Boolean)
    .map(escapeRegExp);
  if (names.length === 0) return null;
  return wholeWords(names);
}

/**
 * The project's own addresses, which may contain the product name because the repository is named after it:
 * `github.com/<owner>/<repo>` and its GitHub Pages site `<owner>.github.io/<repo>`, taken from `brand.website`.
 * Returns a global pattern that removes them from a line before it is checked, or null without a GitHub website.
 * @param {{ website?: string }} brand
 * @returns {RegExp | null}
 */
export function projectUrlPattern(brand) {
  const match = /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+?)\/?$/i.exec(brand.website ?? '');
  if (!match) return null;
  const [owner, repo] = [escapeRegExp(match[1]), escapeRegExp(match[2])];
  return new RegExp(`(?:github\\.com/${owner}|${owner}\\.github\\.io)/${repo}(?![A-Za-z0-9_-])`, 'gi');
}

/**
 * Every line, outside the allowed files, that names the product or one of its applets. The project's own
 * repository and documentation URLs (see `projectUrlPattern`) don't count.
 * @param {{ files: readonly string[], read: (file: string) => string | null, brand: { name: string, executableName: string, website?: string, applets?: Record<string, { name: string }> } }} input
 *   `read` returns null for files to skip (binary or missing).
 * @returns {{ file: string, line: number, text: string }[]}
 */
export function findBrandMentions({ files, read, brand }) {
  const patterns = [brandPattern(brand), appletNamePattern(brand)].filter((pattern) => pattern !== null);
  const urls = projectUrlPattern(brand);
  const strip = (/** @type {string} */ text) => (urls ? text.replace(urls, '') : text);
  const names = (/** @type {string} */ text) => patterns.some((pattern) => pattern.test(text));
  /** @type {{ file: string, line: number, text: string }[]} */
  const found = [];
  for (const file of files) {
    if (BRAND_ALLOWED_FILES.has(file) || BRAND_READER_FILES.has(file)) continue;
    if (names(file)) found.push({ file, line: 0, text: '(file path)' });
    const content = read(file);
    if (content === null) continue;
    content.split(/\r?\n/).forEach((text, index) => {
      if (names(strip(text))) found.push({ file, line: index + 1, text: text.trim() });
    });
  }
  return found;
}

/**
 * What `pnpm brand:rename` must fix in the reader-facing files: each line that still holds a placeholder, each file
 * that doesn't name the current product (its project URLs don't count) and each listed file that is missing.
 * @param {{ read: (file: string) => string | null, brand: { name: string, executableName: string, website?: string, applets?: Record<string, { name: string, descriptor: string }> }, files?: Iterable<string> }} input
 * @returns {{ file: string, line: number, text: string }[]}
 */
export function findReaderFileProblems({ read, brand, files = BRAND_READER_FILES }) {
  const product = brandPattern(brand);
  const urls = projectUrlPattern(brand);
  /** @type {{ file: string, line: number, text: string }[]} */
  const found = [];
  for (const file of files) {
    const content = read(file);
    if (content === null) {
      found.push({ file, line: 0, text: 'missing: remove it from BRAND_READER_FILES in scripts/brand.mjs' });
      continue;
    }
    content.split(/\r?\n/).forEach((text, index) => {
      if (holdsPlaceholder(text, brand)) found.push({ file, line: index + 1, text: text.trim() });
    });
    if (!product.test(urls ? content.replace(urls, '') : content)) {
      found.push({ file, line: 0, text: `doesn't name ${brand.name}` });
    }
  }
  return found;
}

/**
 * @param {string} text
 * @param {Parameters<typeof withBrand>[1]} brand
 */
function holdsPlaceholder(text, brand) {
  try {
    return fillPlaceholders(text, brand) !== text;
  } catch {
    return true; // an applet id the brand doesn't list
  }
}

/**
 * Rewrites a reader-facing file from the `from` brand's names to the `to` brand's: the product name, the executable
 * name, and each applet's name and descriptor (so its titles follow), as whole words with the same case. Then it
 * fills any placeholder with the new names. The `from` project's own URLs stay as they are, so links keep working
 * when only a name changes.
 * @param {string} text
 * @param {{ name: string, executableName: string, website?: string, applets: Record<string, { name: string, descriptor: string }> }} from
 * @param {typeof from} to
 * @returns {string}
 */
export function renameBrand(text, from, to) {
  /** @type {Map<string, string>} */
  const renames = new Map();
  /** @param {string} before @param {string | undefined} after */
  const add = (before, after) => {
    if (after !== undefined && after !== before && !renames.has(before)) renames.set(before, after);
  };
  add(from.name, to.name);
  add(from.executableName, to.executableName);
  for (const [id, applet] of Object.entries(from.applets)) {
    add(applet.name, to.applets[id]?.name);
    add(applet.descriptor, to.applets[id]?.descriptor);
  }
  let renamed = text;
  if (renames.size > 0) {
    // Longest first, so a name that contains another is rewritten whole.
    const pattern = wholeWords(
      [...renames.keys()].sort((a, b) => b.length - a.length).map(escapeRegExp),
      'g',
    );
    const urls = projectUrlPattern(from);
    const kept = urls
      ? [...text.matchAll(urls)].map((match) => [match.index, match.index + match[0].length])
      : [];
    renamed = text.replace(pattern, (match, /** @type {number} */ offset) =>
      kept.some(([start, end]) => offset < end && offset + match.length > start)
        ? match
        : (renames.get(match) ?? match),
    );
  }
  return fillPlaceholders(renamed, to);
}

/**
 * The lines that differ between two versions of a file with the same line count, numbered from 1.
 * @param {string} before
 * @param {string} after
 * @returns {{ line: number, before: string, after: string }[]}
 */
export function changedLines(before, after) {
  const afterLines = after.split(/\r?\n/);
  return before
    .split(/\r?\n/)
    .map((text, index) => ({ line: index + 1, before: text, after: afterLines[index] ?? '' }))
    .filter((change) => change.before !== change.after);
}

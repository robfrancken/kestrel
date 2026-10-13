/** Files allowed to name the product (suite foundation design §3.2). Repository-relative, forward slashes. */
export const BRAND_ALLOWED_FILES = new Set(['packages/brand/brand.json', 'LICENSE', 'CHANGELOG.md']);

/** @param {string} text */
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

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
  return new RegExp(`(?<![A-Za-z0-9])(?:${terms.join('|')})(?![A-Za-z0-9])`, 'i');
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
  return new RegExp(`(?<![A-Za-z0-9])(?:${names.join('|')})(?![A-Za-z0-9])`);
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
    if (BRAND_ALLOWED_FILES.has(file)) continue;
    if (names(file)) found.push({ file, line: 0, text: '(file path)' });
    const content = read(file);
    if (content === null) continue;
    content.split(/\r?\n/).forEach((text, index) => {
      if (names(strip(text))) found.push({ file, line: index + 1, text: text.trim() });
    });
  }
  return found;
}

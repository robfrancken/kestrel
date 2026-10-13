/** Files allowed to name the product (suite foundation design §3.2). Repository-relative, forward slashes. */
export const BRAND_ALLOWED_FILES = new Set(['packages/brand/brand.json', 'LICENSE', 'CHANGELOG.md']);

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
      .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('[\\s_-]*'),
  );
  return new RegExp(`(?<![A-Za-z0-9])(?:${terms.join('|')})(?![A-Za-z0-9])`, 'i');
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
  const escape = (/** @type {string} */ text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const [owner, repo] = [escape(match[1]), escape(match[2])];
  return new RegExp(`(?:github\\.com/${owner}|${owner}\\.github\\.io)/${repo}(?![A-Za-z0-9_-])`, 'gi');
}

/**
 * Every line, outside the allowed files, that names the product. The project's own repository and documentation
 * URLs (see `projectUrlPattern`) don't count.
 * @param {{ files: readonly string[], read: (file: string) => string | null, brand: { name: string, executableName: string, website?: string } }} input
 *   `read` returns null for files to skip (binary or missing).
 * @returns {{ file: string, line: number, text: string }[]}
 */
export function findBrandMentions({ files, read, brand }) {
  const pattern = brandPattern(brand);
  const urls = projectUrlPattern(brand);
  const strip = (/** @type {string} */ text) => (urls ? text.replace(urls, '') : text);
  /** @type {{ file: string, line: number, text: string }[]} */
  const found = [];
  for (const file of files) {
    if (BRAND_ALLOWED_FILES.has(file)) continue;
    if (pattern.test(file)) found.push({ file, line: 0, text: '(file path)' });
    const content = read(file);
    if (content === null) continue;
    content.split(/\r?\n/).forEach((text, index) => {
      if (pattern.test(strip(text))) found.push({ file, line: index + 1, text: text.trim() });
    });
  }
  return found;
}

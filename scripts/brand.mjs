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
 * Every line, outside the allowed files, that names the product.
 * @param {{ files: readonly string[], read: (file: string) => string | null, brand: { name: string, executableName: string } }} input
 *   `read` returns null for files to skip (binary or missing).
 * @returns {{ file: string, line: number, text: string }[]}
 */
export function findBrandMentions({ files, read, brand }) {
  const pattern = brandPattern(brand);
  /** @type {{ file: string, line: number, text: string }[]} */
  const found = [];
  for (const file of files) {
    if (BRAND_ALLOWED_FILES.has(file)) continue;
    if (pattern.test(file)) found.push({ file, line: 0, text: '(file path)' });
    const content = read(file);
    if (content === null) continue;
    content.split(/\r?\n/).forEach((text, index) => {
      if (pattern.test(text)) found.push({ file, line: index + 1, text: text.trim() });
    });
  }
  return found;
}

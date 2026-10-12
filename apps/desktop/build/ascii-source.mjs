// Writes JavaScript source ASCII-only (PERF-2, #62). V8 keeps a script's source as a one-byte string only when every
// character fits in Latin-1; a single typographic quote or the HTML entity table bundled from @xmldom/xmldom turned
// the core's 0.9 MB source into two-byte strings. Each non-ASCII UTF-16 code unit becomes `\uXXXX` (astral
// characters become their surrogate pair), which means the same inside strings, template literals, regular
// expressions (with or without the u flag) and comments. esbuild's `charset: 'ascii'` does the same, but only for
// the files esbuild transforms, not for bundled node_modules.

/** @param {string} code */
export function asciiSource(code) {
  return code.replace(/[^\0-\x7f]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

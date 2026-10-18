// Small readers of ESTree nodes that several rules share.

/**
 * The text of a string literal, or of a template literal without substitutions; null for anything else.
 * @param {import('estree').Node | null | undefined} node
 * @returns {string | null}
 */
export function literalString(node) {
  if (!node) return null;
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0)
    return node.quasis[0]?.value.cooked ?? null;
  return null;
}

/**
 * The name an identifier or a string literal gives a key, import or export.
 * @param {{ type: string, name?: string, value?: unknown }} node
 */
export const nameOf = (node) =>
  node.type === 'Identifier' ? node.name : typeof node.value === 'string' ? node.value : undefined;

import { baseCompile } from '@intlify/message-compiler';

import type { Catalog } from '.';

// Translations are contributors' text (WP 5.22 §3.2, §4): the locale lint checks them before they merge, and this
// keeps only the messages that can be shown as written when they load. Whatever it drops shows in English.

/** The message compiler's node type for a linked message (`NodeTypes` is a const enum, so not exported at run time). */
const LINKED_NODE = 6;

/** Whether an AST node, or any node under it, is a linked message (`@:key`, `@.upper:key`). */
function hasLink(node: unknown): boolean {
  if (node === null || typeof node !== 'object') return false;
  if ((node as { type?: unknown }).type === LINKED_NODE) return true;
  return Object.values(node).some((child) =>
    Array.isArray(child) ? child.some(hasLink) : typeof child === 'object' && hasLink(child),
  );
}

/** A message vue-i18n compiles without an error and that links to no other message. */
function compiles(text: string): boolean {
  let failed = false;
  const { ast } = baseCompile(text, {
    onError: () => {
      failed = true;
    },
  });
  return !failed && !hasLink(ast);
}

/**
 * The translated messages that can be shown: a string under a key English has as a string, not blank, that compiles
 * and links to nothing. Fill brand placeholders first: `{applet.<id>}` doesn't compile.
 */
export function usableMessages(catalog: Catalog, english: Catalog): Catalog {
  const kept: Catalog = {};
  for (const [key, value] of Object.entries(catalog)) {
    // Only English's own keys: never `__proto__`, `toString` or another key Object.prototype answers.
    const source = Object.hasOwn(english, key) ? english[key] : undefined;
    if (typeof value === 'string') {
      if (typeof source === 'string' && value.trim() !== '' && compiles(value)) kept[key] = value;
    } else if (isGroup(value) && isGroup(source)) {
      const group = usableMessages(value, source);
      if (Object.keys(group).length > 0) kept[key] = group;
    }
  }
  return kept;
}

const isGroup = (value: unknown): value is Catalog =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

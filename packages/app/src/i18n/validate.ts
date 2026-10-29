import { baseCompile } from '@intlify/message-compiler';

import type { Catalog } from '.';
import { pluralForms } from './plural';

// Translations are contributors' text (WP 5.22 §3.2, §4): the locale lint checks them before they merge, and this
// keeps only the messages that can be shown as written when they load. Whatever it drops shows in English.

/** The message compiler's node types read here (`NodeTypes` is a const enum, so not exported at run time). */
const NODE = { plural: 1, text: 3, named: 4, list: 5, linked: 6, literal: 9 };

interface AstNode {
  type: number;
  value?: string;
  cases?: AstNode[];
  items?: AstNode[];
}

/** Whether an AST node, or any node under it, is a linked message (`@:key`, `@.upper:key`). */
function hasLink(node: unknown): boolean {
  if (node === null || typeof node !== 'object') return false;
  if ((node as AstNode).type === NODE.linked) return true;
  return Object.values(node).some((child) =>
    Array.isArray(child) ? child.some(hasLink) : typeof child === 'object' && hasLink(child),
  );
}

/** A branch that shows something: text that isn't blank, or a placeholder. */
const showsSomething = (branch: AstNode): boolean =>
  (branch.items ?? []).some((item) =>
    item.type === NODE.text || item.type === NODE.literal
      ? (item.value ?? '').trim() !== ''
      : item.type === NODE.named || item.type === NODE.list,
  );

/**
 * A message's number of plural branches (1 without `|`), or null when it can't be shown as written: it doesn't
 * compile, links to another message, has a branch that shows nothing, or ends in a `{` (which compiles to nothing).
 */
function branches(text: string): number | null {
  if (/\{\s*$/.test(text)) return null;
  let failed = false;
  let body: AstNode;
  try {
    const { ast } = baseCompile(text, {
      onError: () => {
        failed = true;
      },
    });
    if (failed || hasLink(ast)) return null;
    body = (ast as { body: AstNode }).body;
  } catch {
    return null;
  }
  const cases = body.type === NODE.plural ? (body.cases ?? []) : [body];
  return cases.length > 0 && cases.every(showsSomething) ? cases.length : null;
}

/**
 * Whether a translation's plural branches fit `language`: its forms, or one more when English's message starts with
 * a form for zero (three branches). Three branches where the language has three forms (fr, es, pt-BR: one, many,
 * other) and English has a zero form could be either, so they don't fit.
 */
function pluralFits(count: number, englishCount: number, language: string): boolean {
  if (englishCount === 1) return count === 1;
  const forms = pluralForms(language).length;
  const zero = englishCount === pluralForms('en').length + 1;
  if (zero && count === forms + 1) return true;
  return count === forms && !(zero && count === englishCount);
}

/** A translation of `english` in `language` that can be shown as written. Brand placeholders are filled already. */
function usable(text: string, english: string, language: string): boolean {
  if (text.trim() === '') return false;
  const count = branches(text);
  if (count === null) return false;
  // A message without a | has one branch; English's own syntax is the lint's to check.
  const englishCount = text.includes('|') || english.includes('|') ? (branches(english) ?? count) : 1;
  return pluralFits(count, englishCount, language);
}

/**
 * The translated messages that can be shown: a string under a key English has as a string, with a branch for each
 * of the language's plural forms, that compiles, shows something and links to nothing. Fill brand placeholders
 * first: `{applet.<id>}` doesn't compile.
 */
export function usableMessages(catalog: Catalog, english: Catalog, language: string): Catalog {
  const kept: Catalog = {};
  for (const [key, value] of Object.entries(catalog)) {
    // Only English's own keys: never `__proto__`, `toString` or another key Object.prototype answers.
    const source = Object.hasOwn(english, key) ? english[key] : undefined;
    if (typeof value === 'string') {
      if (typeof source === 'string' && usable(value, source, language)) kept[key] = value;
    } else if (isGroup(value) && isGroup(source)) {
      const group = usableMessages(value, source, language);
      if (Object.keys(group).length > 0) kept[key] = group;
    }
  }
  return kept;
}

const isGroup = (value: unknown): value is Catalog =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

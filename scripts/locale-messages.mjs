// The locale lint's rules for one message (WP 5.22 §3.6), read with vue-i18n's own compiler, never a regex.
// scripts/locales.mjs applies them to each file.
import { baseCompile, CompileErrorCodes } from '@intlify/message-compiler';

import { appletNamePattern, brandPattern } from './brand.mjs';

/**
 * @typedef {{ named: string[], brand: string[], text: string }} MessageCase
 * @typedef {{ named: string[], brand: string[], forms: number, linked: boolean, error: string | null, cases: MessageCase[] }} MessageParts
 * @typedef {Parameters<typeof brandPattern>[0] & Parameters<typeof appletNamePattern>[0]} Brand
 * @typedef {[rule: string, message: string]} Problem
 */

/** CLDR's order of the plural categories. */
const PLURAL_ORDER = ['zero', 'one', 'two', 'few', 'many', 'other'];

/** @suite/brand's applet placeholder, `{applet.<id>}`, `{applet.<id>.descriptor}` or `{applet.<id>.title}`, as a key. */
const APPLET_PLACEHOLDER = /^applet\.[a-z][a-z0-9]*(?:\.(?:descriptor|title))?$/;

/** The message compiler's node types it reports here (`NodeTypes` is a const enum, so not exported at run time). */
const NODE = { plural: 1, text: 3, named: 4, list: 5, linked: 6, literal: 9 };

/**
 * Links and URLs: a scheme with `//`, a scheme that runs code or sends mail, `www.`, a Markdown link, or a bare domain
 * such as `example.com`.
 */
const LINK =
  /\b[a-z][a-z0-9+.-]*:\/\/\S*|\b(?:mailto|javascript|data|vbscript|file|tel):\S*|\bwww\.\S+|\]\(|\b(?:[a-z0-9-]+\.)+[a-z]{2,}\b/gi;

/**
 * Keys whose text a user relies on to decide something risky: the database safety gate and the environments, a
 * protected connection, what coding agents and AI may read or do, and every confirmation. A translation of one keeps
 * every placeholder English has, in every form, and a language ships only once all of them are translated and
 * reviewed (WP 5.22 §3.9).
 */
const SAFETY_GROUPS =
  /^(?:safety|shell\.(?:dialog|environment|riskClass)|settings\.protection|connections\.(?:safety|safeMode)|query\.safeMode|structure\.environment|preConnect|mcp\.(?:optIn|connections|reason|sources)|ai)\./;

/** A key with one of these words in it (`deleteConfirm`, `drop`, `confirmDestructive`) describes a risky action. */
const SAFETY_WORDS = new Set([
  'confirm',
  'confirmation',
  'delete',
  'drop',
  'truncate',
  'discard',
  'destructive',
  'kill',
]);

const LINKED = "a linked message (@:key) is never allowed: write the text, and {'@'} for an @";
const PRODUCT_NAME = "write {brand} or {applet.<id>}, never the product's or an applet's name";

/** @param {string} key */
export function isSafetyKey(key) {
  return (
    SAFETY_GROUPS.test(key) ||
    key
      .split('.')
      .some((segment) => segment.split(/(?=[A-Z])/).some((word) => SAFETY_WORDS.has(word.toLowerCase())))
  );
}

/**
 * The plural forms a message in `language` has, in CLDR order: `Intl.PluralRules`, which the app's plural rule uses
 * too.
 * @param {string} language
 */
export function pluralForms(language) {
  const categories = new Intl.PluralRules(language).resolvedOptions().pluralCategories;
  return PLURAL_ORDER.filter((category) => categories.some((found) => found === category));
}

/**
 * What a message holds, from vue-i18n's own compiler: its named and list placeholders (`{name}`, `{0}`), its brand
 * placeholders, its plural forms, whether it links to another message, the first error the compiler reports, and the
 * text of each form (literals such as `{'@'}` as the text they show).
 * @param {string} text
 * @returns {MessageParts}
 */
export function messageParts(text) {
  /** @type {string[]} */
  const errors = [];
  const { ast } = baseCompile(text, {
    onError: (error) => {
      const { start, end } = error.location ?? { start: { offset: 0 }, end: { offset: 0 } };
      // vue-i18n can't compile {applet.<id>}: @suite/brand fills it in before vue-i18n sees the message.
      const brandToken = APPLET_PLACEHOLDER.test(text.slice(start.offset, end.offset));
      if (!(error.code === CompileErrorCodes.INVALID_TOKEN_IN_PLACEHOLDER && brandToken)) {
        errors.push(error.message);
      }
    },
  });
  let linked = false;
  const body = /** @type {{ type: number, cases?: unknown[] }} */ (ast.body);
  const messages = body.type === NODE.plural ? (body.cases ?? []) : [body];
  const cases = messages.map((message) => {
    /** @type {MessageCase} */
    const parts = { named: [], brand: [], text: '' };
    const items = /** @type {{ type: number, key?: unknown, index?: number, value?: string }[]} */ (
      /** @type {{ items?: unknown[] }} */ (message).items ?? []
    );
    for (const item of items) {
      if (item.type === NODE.text || item.type === NODE.literal) parts.text += item.value ?? '';
      else if (item.type === NODE.list) parts.named.push(String(item.index));
      else if (item.type === NODE.linked) linked = true;
      else if (item.type === NODE.named) {
        const key = String(item.key);
        (key === 'brand' || APPLET_PLACEHOLDER.test(key) ? parts.brand : parts.named).push(key);
      }
    }
    return parts;
  });
  return {
    named: cases.flatMap((parts) => parts.named),
    brand: cases.flatMap((parts) => parts.brand),
    forms: cases.length,
    linked,
    error: errors[0] ?? null,
    cases,
  };
}

/**
 * Whether a text names the product or one of its applets, by the patterns `pnpm brand:check` uses.
 * @param {Brand} brand
 */
export function nameCheck(brand) {
  const patterns = [brandPattern(brand), appletNamePattern(brand)].filter((pattern) => pattern !== null);
  return (/** @type {string} */ text) => patterns.some((pattern) => pattern.test(text));
}

/** @param {string[]} values */
const placeholders = (values) => values.map((value) => `{${value}}`).join(', ');

/** @param {MessageParts} parts */
const shownText = (parts) => parts.cases.map((one) => one.text).join(' | ');

/** @param {string[]} values */
const counts = (values) => {
  /** @type {Map<string, number>} */
  const found = new Map();
  for (const value of values) found.set(value, (found.get(value) ?? 0) + 1);
  return found;
};

/** @param {string} text */
const links = (text) =>
  [...text.matchAll(LINK)].map(([link]) => link.replace(/[.,;:!?)\]}'"’”»…]+$/u, '').toLowerCase());

/**
 * Whether the translation keeps English's brand placeholders: the same ones, as many times, in a message without
 * plural forms; the same ones in a plural message, whose forms don't line up with English's.
 * @param {MessageParts} english
 * @param {MessageParts} translation
 */
function sameBrand(english, translation) {
  const key = (/** @type {string[]} */ values) => JSON.stringify([...values].sort());
  if (english.forms === 1 && translation.forms === 1) return key(english.brand) === key(translation.brand);
  return key([...new Set(english.brand)]) === key([...new Set(translation.brand)]);
}

/**
 * @param {string} language
 * @param {number} englishForms
 * @param {number} forms
 */
function pluralProblem(language, englishForms, forms) {
  if (englishForms === 1) {
    return forms > 1
      ? `English has no plural forms here, so neither does a translation: write {'|'} for a |`
      : null;
  }
  const needed = pluralForms(language);
  const zero = englishForms === 3; // "No tables | One table | {count} tables"
  if (forms === needed.length || (zero && forms === needed.length + 1)) return null;
  const s = needed.length === 1 ? '' : 's';
  const withZero = zero ? `, or ${needed.length + 1} with a first form for zero` : '';
  return `${language} needs ${needed.length} form${s} (${needed.join(' | ')})${withZero}`;
}

/**
 * The placeholders a safety message must keep in every form, and how often: each one every English form has, as
 * many times as every English form has it.
 * @param {MessageParts} english
 * @param {MessageParts} translation
 */
function droppedSafetyPlaceholders(english, translation) {
  const perCase = english.cases.map((one) => counts([...one.named, ...one.brand]));
  const kept = [...(perCase[0]?.keys() ?? [])].map(
    (name) =>
      /** @type {[string, number]} */ ([name, Math.min(...perCase.map((found) => found.get(name) ?? 0))]),
  );
  return kept.filter(
    ([name, times]) =>
      times > 0 &&
      translation.cases.some((one) => (counts([...one.named, ...one.brand]).get(name) ?? 0) < times),
  );
}

/**
 * The rules an English message breaks: the source is checked too, so a translation is never measured against a
 * broken one.
 * @param {string} text
 * @param {(text: string) => boolean} names
 * @returns {Problem[]}
 */
export function englishProblems(text, names) {
  const parts = messageParts(text);
  /** @type {Problem[]} */
  const problems = [];
  if (parts.error) problems.push(['syntax', `vue-i18n can't compile it: ${parts.error}`]);
  else if (parts.linked) problems.push(['linked', LINKED]);
  if (names(shownText(parts))) problems.push(['productName', PRODUCT_NAME]);
  return problems;
}

/**
 * The rules a translated message breaks, measured against English's message under the same key.
 * @param {{ key: string, english: string, text: string, language: string, names: (text: string) => boolean }} input
 * @returns {Problem[]}
 */
export function translationProblems({ key, english, text, language, names }) {
  const translation = messageParts(text);
  if (translation.error) return [['syntax', `vue-i18n can't compile it: ${translation.error}`]];
  if (translation.linked) return [['linked', LINKED]];
  const source = messageParts(english);
  if (source.error) return []; // English's own syntax finding covers it.
  /** @type {Problem[]} */
  const problems = [];
  const extra = [...new Set(translation.named)].filter((name) => !source.named.includes(name));
  if (extra.length > 0) {
    problems.push([
      'extraParam',
      `${placeholders(extra)} isn't in English: a translation uses only English's placeholders`,
    ]);
  }
  const missing = [...new Set(source.named)].filter((name) => !translation.named.includes(name));
  if (missing.length > 0) {
    problems.push([
      'missingParam',
      `${placeholders(missing)} is missing: keep every placeholder English has`,
    ]);
  }
  if (!sameBrand(source, translation)) {
    problems.push([
      'brand',
      source.brand.length > 0
        ? `keep English's brand placeholders, as many times: ${placeholders(source.brand)}`
        : 'English has no brand placeholder here, so neither does a translation',
    ]);
  }
  const plural = pluralProblem(language, source.forms, translation.forms);
  if (plural) problems.push(['plural', plural]);
  const shown = shownText(translation);
  if (names(shown)) problems.push(['productName', PRODUCT_NAME]);
  const markup = ['<', '>'].filter((char) => shown.includes(char) && !shownText(source).includes(char));
  if (markup.length > 0) {
    problems.push([
      'markup',
      `${markup.join(' and ')} isn't in English: messages are plain text, never HTML or markup`,
    ]);
  }
  const englishLinks = new Set(links(shownText(source)));
  const added = [...new Set(links(shown))].filter((link) => !englishLinks.has(link));
  if (added.length > 0) problems.push(['url', `a link or URL English doesn't have: ${added.join(', ')}`]);
  if (isSafetyKey(key)) {
    const dropped = droppedSafetyPlaceholders(source, translation);
    if (dropped.length > 0) {
      const list = dropped.map(([name, times]) => `{${name}}${times > 1 ? ` ×${times}` : ''}`).join(', ');
      problems.push([
        'safety',
        `a safety message keeps every placeholder English has, in every form: ${list}`,
      ]);
    }
  }
  return problems;
}

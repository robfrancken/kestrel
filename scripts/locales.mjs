// The locale lint (WP 5.22 §3.6): each translation file, locales/<lang>.json, is checked against the en.json beside
// it. Translations come from contributors through Weblate, so they are untrusted text: a broken or misleading message
// must fail here, before a reviewer who can't read the language merges it. The rules for one message live in
// scripts/locale-messages.mjs; scripts/check-locales.mjs is the command (`pnpm locales:check`).
import path from 'node:path';

import { englishProblems, isSafetyKey, nameCheck, translationProblems } from './locale-messages.mjs';

/**
 * @typedef {{ file: string, key: string, rule: string, level: 'error' | 'warning', message: string }} Finding
 * @typedef {{ file: string, text: string }} LocaleFile
 * @typedef {{ folder: string, english: LocaleFile | null, translations: LocaleFile[] }} LocaleFolder
 * @typedef {import('./locale-messages.mjs').Brand} Brand
 */

/** The general.language setting's pattern (packages/contracts/src/settings.ts); a test keeps the two the same. */
export const LANGUAGE_TAG = /^(?:system|[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*)$/;

/** Generated from English when the app runs (WP 5.22 §3.7), so never a file. */
const PSEUDO_LANGUAGES = ['en-XA', 'ar-XB'];

/** English, the source language, however its tag is written: `en-US` and `en-Latn` are `en.json`. */
const ENGLISH = new Intl.Locale('en').maximize().baseName;

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/** @param {string} file */
const languageOf = (file) => path.posix.basename(file, '.json');

/** `a`, `a.b` and `a.b.c` for `a.b.c`. @param {string} key */
const prefixes = (key) => key.split('.').map((_, i, segments) => segments.slice(0, i + 1).join('.'));

/**
 * Why `language` can't name a translation file, or null: it must be a BCP 47 tag the general.language setting accepts,
 * written as `Intl` writes it, and neither a pseudo-language nor English.
 * @param {string} language
 */
function languageFileProblem(language) {
  const canonical = (/** @type {string} */ tag) => {
    try {
      return Intl.getCanonicalLocales(tag)[0] ?? null;
    } catch {
      return null;
    }
  };
  const tag = canonical(language);
  if (language === 'system' || language.length > 35 || !LANGUAGE_TAG.test(language) || !tag) {
    const hyphenated = language.includes('_') ? canonical(language.replaceAll('_', '-')) : null;
    return hyphenated
      ? `language tags take a hyphen: ${hyphenated}.json`
      : `"${language}" isn't a language tag the general.language setting accepts (BCP 47, such as de or pt-BR)`;
  }
  if (tag !== language) return `write it ${tag}.json`;
  if (PSEUDO_LANGUAGES.includes(language)) {
    return `${language} is a pseudo-language: the app makes it from English, so it is never a file`;
  }
  if (new Intl.Locale(language).maximize().baseName === ENGLISH)
    return `${language} is English: en.json is its file`;
  return null;
}

/**
 * A locale file's one JSON object, or why it isn't one.
 * @param {string} text
 * @returns {{ value: Record<string, unknown>, error: null } | { value: null, error: string }}
 */
function parseObject(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return { value: null, error: `invalid JSON: ${/** @type {Error} */ (error).message}` };
  }
  return isRecord(value)
    ? { value, error: null }
    : { value: null, error: 'a locale file holds one JSON object' };
}

/**
 * The entries in order, each key flattened: `a.b` whether the file nests it or writes it flat.
 * @param {Record<string, unknown>} node
 * @param {string} [prefix]
 * @returns {[string, unknown][]}
 */
function flatten(node, prefix = '') {
  return Object.entries(node).flatMap(([name, child]) => {
    const key = prefix ? `${prefix}.${name}` : name;
    return isRecord(child) ? flatten(child, key) : [/** @type {[string, unknown]} */ ([key, child])];
  });
}

/**
 * Every rule each file in one locale folder breaks: English's own messages (`json`, `syntax`, `linked`,
 * `productName`), then each translation's name, and each translated message against English's.
 * @param {LocaleFolder & { brand: Brand }} folder
 * @returns {Finding[]}
 */
export function checkFolder({ english, translations, brand }) {
  /** @type {Finding[]} */
  const findings = [];
  /** @param {string} file @param {string} key @param {string} rule @param {string} message @param {'error' | 'warning'} [level] */
  const add = (file, key, rule, message, level = 'error') =>
    findings.push({ file, key, rule, level, message });
  if (!english) {
    for (const { file } of translations)
      add(file, '', 'fileName', 'no en.json beside it to check it against');
    return findings;
  }
  const names = nameCheck(brand);
  const source = parseObject(english.text);
  if (source.error) add(english.file, '', 'json', source.error);
  /** @type {Map<string, string>} */
  const messages = new Map();
  for (const [key, value] of source.value ? flatten(source.value) : []) {
    if (typeof value !== 'string') {
      add(english.file, key, 'json', 'a message is a string');
      continue;
    }
    messages.set(key, value);
    for (const [rule, message] of englishProblems(value, names)) add(english.file, key, rule, message);
  }
  // The keys English uses as groups: `a` and `a.b` for the message `a.b.c`.
  const groups = new Set([...messages.keys()].flatMap((key) => prefixes(key).slice(0, -1)));
  for (const { file, text } of translations) {
    const language = languageOf(file);
    const problem = languageFileProblem(language);
    if (problem) {
      add(file, '', 'fileName', problem);
      continue;
    }
    if (source.error) continue;
    const translation = parseObject(text);
    if (translation.error) {
      add(file, '', 'json', translation.error);
      continue;
    }
    /** @type {Set<string>} */
    const reported = new Set();
    for (const [key, value] of flatten(translation.value)) {
      const englishText = messages.get(key);
      if (englishText === undefined) {
        const leaf = prefixes(key).find((prefix) => messages.has(prefix));
        if (groups.has(key)) add(file, key, 'json', 'English has a group of messages here, not one message');
        else if (leaf && !reported.has(leaf))
          add(file, leaf, 'json', 'English has one message here, not a group');
        else if (!leaf) {
          add(
            file,
            key,
            'extraKey',
            'English has no such key; pnpm locales:check --fix removes it',
            'warning',
          );
        }
        if (leaf) reported.add(leaf);
      } else if (typeof value !== 'string') {
        add(file, key, 'json', 'a message is a string');
      } else if (value === '') {
        add(
          file,
          key,
          'empty',
          'an empty message shows English anyway; pnpm locales:check --fix removes it',
          'warning',
        );
      } else {
        const problems = translationProblems({ key, english: englishText, text: value, language, names });
        for (const [rule, message] of problems) add(file, key, rule, message);
      }
    }
  }
  return findings;
}

/**
 * The translation with only what English has and isn't empty, in English's order and shape (flat or nested), for
 * `--fix`.
 * @param {Record<string, unknown>} english
 * @param {Record<string, unknown>} translation
 * @returns {Record<string, unknown>}
 */
export function pruneExtras(english, translation) {
  const messages = new Map(flatten(translation));
  /** @param {Record<string, unknown>} node @param {string} prefix @returns {Record<string, unknown>} */
  const walk = (node, prefix) => {
    /** @type {Record<string, unknown>} */
    const kept = {};
    for (const [name, value] of Object.entries(node)) {
      const key = prefix ? `${prefix}.${name}` : name;
      if (isRecord(value)) {
        const inner = walk(value, key);
        if (Object.keys(inner).length > 0) kept[name] = inner;
      } else {
        const text = messages.get(key);
        if (typeof text === 'string' && text !== '') kept[name] = text;
      }
    }
    return kept;
  };
  return walk(english, '');
}

/**
 * The translation files `--fix` rewrites, with their new text: each one with a key English doesn't have, or an empty
 * message. Files it can't read, or whose name is wrong, are left alone.
 * @param {LocaleFolder[]} folders
 * @returns {LocaleFile[]}
 */
export function fixes(folders) {
  return folders.flatMap(({ english, translations }) => {
    const source = english && parseObject(english.text).value;
    if (!source) return [];
    return translations.flatMap(({ file, text }) => {
      const translation = parseObject(text).value;
      if (!translation || languageFileProblem(languageOf(file))) return [];
      const pruned = pruneExtras(source, translation);
      if (flatten(pruned).length === flatten(translation).length) return [];
      return [{ file, text: `${JSON.stringify(pruned, null, 2)}\n` }];
    });
  });
}

/**
 * Per language, how many of English's messages it translates usably (present, not empty, breaking no rule), the same
 * for the safety keys, and which keys each folder lacks: what `--report` prints, and what the bar to ship a language
 * is measured against (WP 5.22 §3.9).
 * @param {LocaleFolder[]} folders
 * @param {Brand} brand
 */
export function completeness(folders, brand) {
  const checked = folders.flatMap((folder) => {
    const source = folder.english && parseObject(folder.english.text).value;
    if (!source) return [];
    const keys = flatten(source)
      .filter(([, value]) => typeof value === 'string')
      .map(([key]) => key);
    return [{ folder, keys, findings: checkFolder({ ...folder, brand }) }];
  });
  const languages = [
    ...new Set(
      folders.flatMap(({ translations }) =>
        translations.map(({ file }) => languageOf(file)).filter((language) => !languageFileProblem(language)),
      ),
    ),
  ].sort();
  return languages.map((language) => {
    /** @type {{ folder: string, keys: string[] }[]} */
    const missingPerFolder = [];
    const row = { language, total: 0, usable: 0, safetyTotal: 0, safetyUsable: 0, missing: missingPerFolder };
    for (const { folder, keys, findings } of checked) {
      const file = `${folder.folder}/${language}.json`;
      const text = folder.translations.find((one) => one.file === file)?.text;
      const translation = text === undefined ? null : parseObject(text).value;
      const messages = new Map(translation ? flatten(translation) : []);
      const broken = new Set(
        findings.filter((one) => one.file === file && one.level === 'error').map((one) => one.key),
      );
      const usable = (/** @type {string} */ key) => {
        const message = messages.get(key);
        return typeof message === 'string' && message !== '' && !broken.has(key);
      };
      const missing = keys.filter((key) => !usable(key));
      const safety = keys.filter(isSafetyKey);
      row.total += keys.length;
      row.usable += keys.length - missing.length;
      row.safetyTotal += safety.length;
      row.safetyUsable += safety.filter(usable).length;
      if (missing.length > 0) missingPerFolder.push({ folder: folder.folder, keys: missing });
    }
    return row;
  });
}

/**
 * The locale folders among `files` (repository-relative, forward slashes): every `locales/*.json`, grouped by folder,
 * English apart. `read` returns null for a file to skip.
 * @param {readonly string[]} files
 * @param {(file: string) => string | null} read
 * @returns {LocaleFolder[]}
 */
export function localeFolders(files, read) {
  /** @type {Map<string, LocaleFolder>} */
  const folders = new Map();
  for (const file of files) {
    if (!/(?:^|\/)locales\/[^/]+\.json$/.test(file)) continue;
    const text = read(file);
    if (text === null) continue;
    const folder = path.posix.dirname(file);
    const entry = folders.get(folder) ?? { folder, english: null, translations: [] };
    folders.set(folder, entry);
    if (languageOf(file) === 'en') entry.english = { file, text };
    else entry.translations.push({ file, text });
  }
  return [...folders.values()];
}

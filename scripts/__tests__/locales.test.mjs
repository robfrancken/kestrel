import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { isSafetyKey, messageParts, pluralForms } from '../locale-messages.mjs';
import { checkFolder, completeness, LANGUAGE_TAG, localeFolders, pruneExtras } from '../locales.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const script = path.join(root, 'scripts/check-locales.mjs');
const brand = {
  name: 'Acme Tools',
  executableName: 'acme-tools',
  applets: { database: { name: 'Quasar', descriptor: 'Databases' } },
};
const FOLDER = 'packages/x/locales';
const EN = `${FOLDER}/en.json`;

/**
 * Checks translations (by language) against `english`; a string translation is the file's raw text.
 * @param {unknown} english
 * @param {Record<string, unknown>} translations
 */
function check(english, translations) {
  return checkFolder({
    folder: FOLDER,
    english: { file: EN, text: JSON.stringify(english) },
    translations: Object.entries(translations).map(([language, value]) => ({
      file: `${FOLDER}/${language}.json`,
      text: typeof value === 'string' ? value : JSON.stringify(value),
    })),
    brand,
  });
}

/**
 * The findings for one English message and its translation into `language`, under `key`, as [rule, level] pairs.
 * @param {string} english
 * @param {string} translation
 * @param {{ language?: string, key?: string }} [options]
 */
function rulesFor(english, translation, { language = 'de', key = 'a.b' } = {}) {
  const tree = (/** @type {string} */ text) => ({ [key]: text });
  return check(tree(english), { [language]: tree(translation) }).map((finding) => [
    finding.rule,
    finding.level,
  ]);
}

describe('pluralForms', () => {
  it('gives en 2, de 2, ja 1, zh-Hans 1, pl 4 and ar 6, and records es, fr and pt-BR as Node reports them', () => {
    expect(pluralForms('en')).toEqual(['one', 'other']);
    expect(pluralForms('de')).toEqual(['one', 'other']);
    expect(pluralForms('ja')).toEqual(['other']);
    expect(pluralForms('zh-Hans')).toEqual(['other']);
    expect(pluralForms('pl')).toEqual(['one', 'few', 'many', 'other']);
    expect(pluralForms('ar')).toEqual(['zero', 'one', 'two', 'few', 'many', 'other']);
    // Current ICU gives these three a "many" form for large round numbers (1000000), so translators need three.
    for (const language of ['es', 'fr', 'pt-BR'])
      expect(pluralForms(language)).toEqual(['one', 'many', 'other']);
  });
});

describe('messageParts', () => {
  it('lists the named placeholders, the brand placeholders and the plural forms', () => {
    expect(messageParts('{brand} drops {count} tables in {name} | {applet.database.title} {0}')).toEqual({
      named: ['count', 'name', '0'],
      brand: ['brand', 'applet.database.title'],
      forms: 2,
      linked: false,
      error: null,
      cases: [
        { named: ['count', 'name'], brand: ['brand'], text: ' drops  tables in ' },
        { named: ['0'], brand: ['applet.database.title'], text: ' ' },
      ],
    });
  });

  it("renders literals as the text they show: {'@'} and {'<'}", () => {
    expect(messageParts("user{'@'}host {'<'}b{'>'}").cases[0]?.text).toBe('user@host <b>');
  });

  it('notices a linked message', () => {
    expect(messageParts('See @:other.key').linked).toBe(true);
    expect(messageParts('See @.upper:other').linked).toBe(true);
  });

  it('reports what the compiler rejects, and accepts the brand placeholders it would reject', () => {
    expect(messageParts('Hello {name').error).toBe('Unterminated closing brace');
    expect(messageParts('Hello {na%me}').error).toMatch(/Invalid token in placeholder/);
    expect(messageParts('{applet.Database}').error).toMatch(/Invalid token in placeholder/);
    expect(messageParts('{applet.database} and {applet.database.descriptor}').error).toBeNull();
  });
});

describe('isSafetyKey', () => {
  it.each([
    'safety.confirm.heading.editor',
    'shell.dialog.execution.confirm',
    'shell.environment.production',
    'shell.riskClass.destructive',
    'settings.protection.intro',
    'connections.safeMode.readOnly',
    'preConnect.message',
    'mcp.optIn.trifecta',
    'ai.context.title',
    'connections.tree.deleteMessage',
    'structure.drop.cascade',
    'users.drop.title',
    'code.discard.message',
    'serverActivity.kill.noteQuery',
    'projects.confirm.typedLabel',
  ])('marks %s', (key) => expect(isSafetyKey(key)).toBe(true));

  it.each([
    'shell.home.title',
    'query.toolbar.run',
    'query.result.truncated',
    'deploy.logs.dropped',
    'snapshotDiff.deleted',
    'shell.menu.dropdown',
  ])('leaves %s alone', (key) => expect(isSafetyKey(key)).toBe(false));
});

describe('checkFolder', () => {
  it('passes a complete translation and a partial one', () => {
    const english = { a: { b: 'Delete {name}?', c: '{count} row | {count} rows' }, d: 'Open {brand}' };
    expect(
      check(english, {
        de: { a: { b: '{name} löschen?', c: '{count} Zeile | {count} Zeilen' }, d: '{brand} öffnen' },
        fr: { d: 'Ouvrir {brand}' },
      }),
    ).toEqual([]);
  });

  describe('fileName', () => {
    it.each([
      ['pt_BR', /hyphen/],
      ['pt-br', /write it pt-BR/],
      ['system', /isn't a language tag/],
      ['english', /isn't a language tag/],
      ['en-XA', /pseudo-language/],
      ['ar-XB', /pseudo-language/],
      ['en-US', /English/],
      ['en-Latn', /English/],
    ])('refuses %s.json', (language, message) => {
      const [finding] = check({ a: 'A' }, { [language]: { a: 'B' } });
      expect(finding).toMatchObject({
        rule: 'fileName',
        level: 'error',
        file: `${FOLDER}/${language}.json`,
        key: '',
      });
      expect(finding?.message).toMatch(message);
    });

    it.each(['de', 'pt-BR', 'zh-Hans', 'en-GB', 'gsw'])('accepts %s.json', (language) => {
      expect(check({ a: 'A' }, { [language]: { a: 'B' } })).toEqual([]);
    });

    it('accepts exactly the tags the general.language setting accepts', () => {
      const settings = readFileSync(path.join(root, 'packages/contracts/src/settings.ts'), 'utf8');
      expect(settings).toContain(`.regex(/${LANGUAGE_TAG.source}/)`);
    });

    it('refuses a translation without an en.json beside it', () => {
      const findings = checkFolder({
        folder: FOLDER,
        english: null,
        translations: [{ file: `${FOLDER}/de.json`, text: '{}' }],
        brand,
      });
      expect(findings).toEqual([
        expect.objectContaining({ rule: 'fileName', level: 'error', file: `${FOLDER}/de.json`, key: '' }),
      ]);
    });
  });

  describe('json', () => {
    it('refuses invalid JSON, in a translation and in English', () => {
      expect(check({ a: 'A' }, { de: '{ "a": ' })).toEqual([
        expect.objectContaining({ rule: 'json', level: 'error', file: `${FOLDER}/de.json`, key: '' }),
      ]);
      const findings = checkFolder({
        folder: FOLDER,
        english: { file: EN, text: '[' },
        translations: [],
        brand,
      });
      expect(findings).toEqual([expect.objectContaining({ rule: 'json', file: EN, key: '' })]);
    });

    it('refuses a message where English has a group, a group where English has a message, and a non-string', () => {
      const findings = check({ a: { b: 'B' }, c: 'C', d: 'D' }, { de: { a: 'A', c: { x: 'X' }, d: 4 } });
      expect(findings.map(({ rule, key, level }) => [rule, key, level])).toEqual([
        ['json', 'a', 'error'],
        ['json', 'c', 'error'],
        ['json', 'd', 'error'],
      ]);
    });
  });

  describe('syntax', () => {
    it('refuses a translated message the compiler rejects', () => {
      const [finding] = check({ a: { b: 'Hello {name}' } }, { de: { a: { b: 'Hallo {name' } } });
      expect(finding).toMatchObject({
        rule: 'syntax',
        level: 'error',
        file: `${FOLDER}/de.json`,
        key: 'a.b',
      });
      expect(finding?.message).toContain('Unterminated closing brace');
    });

    it('checks English too', () => {
      expect(check({ a: 'Hello {name' }, {})).toEqual([
        expect.objectContaining({ rule: 'syntax', level: 'error', file: EN, key: 'a' }),
      ]);
    });

    it("refuses an @ that isn't written {'@'}", () => {
      expect(rulesFor('Mail us', 'Schreib an team@example')).toEqual([['syntax', 'error']]);
    });
  });

  it('linked: refuses a linked message, in English too', () => {
    expect(rulesFor('Run it', 'Siehe @:other.key')).toEqual([['linked', 'error']]);
    expect(rulesFor('Same as @.lower:other', 'Wie oben')).toEqual([['linked', 'error']]);
  });

  it('extraParam: refuses a placeholder English does not have', () => {
    const [finding] = check({ a: 'Open {name}' }, { de: { a: '{name} öffnen mit {secret}' } });
    expect(finding).toMatchObject({
      rule: 'extraParam',
      level: 'error',
      file: `${FOLDER}/de.json`,
      key: 'a',
    });
    expect(finding?.message).toContain('{secret}');
    expect(rulesFor('Line {0}', 'Zeile {1}')).toContainEqual(['extraParam', 'error']);
  });

  describe('missingParam', () => {
    it("refuses a message without one of English's placeholders", () => {
      const [finding] = check({ a: 'Delete {name}?' }, { de: { a: 'Löschen?' } });
      expect(finding).toMatchObject({ rule: 'missingParam', level: 'error', key: 'a' });
      expect(finding?.message).toContain('{name}');
    });

    it('accepts a plural form without the placeholder, and refuses a placeholder in no form', () => {
      const english = 'One table | {count} tables';
      expect(rulesFor(english, 'Eine Tabelle | {count} Tabellen')).toEqual([]);
      expect(rulesFor(english, 'Eine Tabelle | Tabellen')).toEqual([['missingParam', 'error']]);
    });
  });

  describe('brand', () => {
    it.each([
      ['{brand} is up to date', 'Ist aktuell'],
      ['{brand} is up to date', '{brand} ist aktuell, {brand}'],
      ['Open {applet.database}', 'Öffne {applet.database.title}'],
      ['Open it', 'Öffne {brand}'],
    ])('refuses %j translated %j', (english, translation) => {
      expect(rulesFor(english, translation)).toEqual([['brand', 'error']]);
    });

    it('names the placeholders English has', () => {
      const [finding] = check({ a: '{brand} is up to date' }, { de: { a: 'Ist aktuell' } });
      expect(finding?.message).toContain('{brand}');
    });
  });

  describe('plural', () => {
    it("refuses a form count that isn't the language's", () => {
      const [finding] = check({ a: 'One table | {count} tables' }, { pl: { a: 'Tabela | {count} tabel' } });
      expect(finding).toMatchObject({ rule: 'plural', level: 'error', file: `${FOLDER}/pl.json`, key: 'a' });
      expect(finding?.message).toBe('pl needs 4 forms (one | few | many | other)');
    });

    it('accepts one more form for zero only when English has a zero form', () => {
      const zero = 'No tables | One table | {count} tables';
      const four = '{count} tabel | {count} tabela | {count} tabel | {count} tabeli';
      expect(rulesFor(zero, four, { language: 'pl' })).toEqual([]);
      expect(rulesFor(zero, `Brak tabel | ${four}`, { language: 'pl' })).toEqual([]);
      expect(rulesFor('One table | {count} tables', `Brak tabel | ${four}`, { language: 'pl' })).toEqual([
        ['plural', 'error'],
      ]);
      const [finding] = check({ a: zero }, { pl: { a: 'Brak | {count} tabel' } });
      expect(finding?.message).toBe(
        'pl needs 4 forms (one | few | many | other), or 5 with a first form for zero',
      );
    });

    it("accepts one form where the language has one, and refuses a | English doesn't pluralize", () => {
      expect(rulesFor('One table | {count} tables', '{count} 個のテーブル', { language: 'ja' })).toEqual([]);
      expect(rulesFor('Tables', 'Tabelle | Tabellen')).toEqual([['plural', 'error']]);
    });
  });

  describe('productName', () => {
    it.each([
      ['de', 'Acme Tools ist aktuell'],
      ['de', 'acme-tools starten'],
      ['de', 'Quasar öffnen'],
      ['en', 'Open Quasar'],
    ])('refuses the real name in %s: %j', (language, text) => {
      const findings =
        language === 'en'
          ? check({ a: text }, {})
          : check({ a: 'Open {brand}' }, { [language]: { a: `{brand} ${text}` } });
      expect(findings).toEqual([expect.objectContaining({ rule: 'productName', level: 'error', key: 'a' })]);
    });

    it('sees through literals', () => {
      expect(rulesFor('Open it', "Öffne {'Acme'} Tools")).toEqual([['productName', 'error']]);
    });
  });

  describe('markup', () => {
    it('refuses < and > a message English has none of, written plain or as literals', () => {
      expect(rulesFor('Bold text', '<b>Fetter</b> Text')).toEqual([['markup', 'error']]);
      expect(rulesFor('Bold text', "{'<'}b{'>'}Fetter Text")).toEqual([['markup', 'error']]);
      expect(rulesFor('a or b', 'a > b')).toEqual([['markup', 'error']]);
    });

    it('accepts them where English has them', () => {
      expect(rulesFor('A local branch, origin/<branch>', 'Ein lokaler Branch, origin/<Zweig>')).toEqual([]);
      expect(rulesFor('Type > for commands', 'Tippe > für Befehle')).toEqual([]);
    });
  });

  describe('url', () => {
    it.each([
      'Mehr unter https://evil.example/login',
      'Mehr unter www.evil.example',
      'Besuche evil.example, um es zu reparieren',
      'Schreib an mailto:x',
      'Siehe [hier](x)',
    ])('refuses a link English does not have: %j', (translation) => {
      expect(rulesFor('Read more', translation)).toEqual([['url', 'error']]);
    });

    it('accepts the links English has, whatever the punctuation after them', () => {
      expect(rulesFor('Links may use http://.', 'Links können http:// verwenden.')).toEqual([]);
      expect(rulesFor('Such as shop.example.com.', 'Etwa shop.example.com.')).toEqual([]);
      expect(rulesFor('Sign in to GitHub.com', 'Bei github.com anmelden')).toEqual([]);
    });

    it('names the link', () => {
      const [finding] = check({ a: 'Read more' }, { de: { a: 'Mehr unter https://evil.example' } });
      expect(finding?.message).toContain('https://evil.example');
    });
  });

  describe('safety', () => {
    it('keeps every placeholder English has, as often as English has it', () => {
      const english = 'Type {name} to drop {name}';
      expect(rulesFor(english, 'Tippe {name}, um es zu löschen', { key: 'safety.confirm.typed' })).toEqual([
        ['safety', 'error'],
      ]);
      expect(rulesFor(english, 'Tippe {name}, um es zu löschen', { key: 'query.hint' })).toEqual([]);
    });

    it('keeps, in every form, the placeholders every English form has', () => {
      const english = 'Drop {count} table in {schema} | Drop {count} tables in {schema}';
      const forms = (/** @type {string} */ last) =>
        `Usuń {count} tabelę w {schema} | Usuń {count} tabele w {schema} | Usuń {count} tabel w {schema} | ${last}`;
      const key = 'structure.drop.confirm';
      expect(rulesFor(english, forms('Usuń {count} tabeli w {schema}'), { language: 'pl', key })).toEqual([]);
      expect(rulesFor(english, forms('Usuń tabeli w {schema}'), { language: 'pl', key })).toEqual([
        ['safety', 'error'],
      ]);
    });

    it('names the placeholder and says why', () => {
      const [finding] = check(
        { safety: { a: 'Type {name} to drop {name}' } },
        { de: { safety: { a: 'Tippe {name}' } } },
      );
      expect(finding).toMatchObject({ rule: 'safety', level: 'error', key: 'safety.a' });
      expect(finding?.message).toContain('{name}');
    });
  });

  it('extraKey: warns about a key English does not have', () => {
    expect(check({ a: 'A' }, { de: { a: 'A', gone: 'Weg', old: { b: 'B' } } })).toEqual([
      expect.objectContaining({ rule: 'extraKey', level: 'warning', key: 'gone' }),
      expect.objectContaining({ rule: 'extraKey', level: 'warning', key: 'old.b' }),
    ]);
  });

  it('empty: warns about an empty string, and checks nothing else in it', () => {
    expect(check({ a: 'Delete {name}?' }, { de: { a: '' } })).toEqual([
      expect.objectContaining({ rule: 'empty', level: 'warning', key: 'a' }),
    ]);
  });

  it('flat main-process files are checked like nested ones', () => {
    const english = { 'update.ready.title': 'Restart to update to {version}?', 'menu.settings': 'Settings…' };
    for (const translation of [
      { 'update.ready.title': 'Neu starten?', 'menu.settings': 'Einstellungen…' },
      { update: { ready: { title: 'Neu starten?' } }, menu: { settings: 'Einstellungen…' } },
    ]) {
      expect(check(english, { de: translation })).toEqual([
        expect.objectContaining({ rule: 'missingParam', key: 'update.ready.title' }),
      ]);
    }
  });
});

describe('pruneExtras', () => {
  it("removes extra keys and empty strings, keeps English's order, and changes nothing else", () => {
    const english = { a: 'A', b: { c: 'C', d: 'D' }, e: 'E {x}' };
    const translation = { e: 'Kaputt {x', gone: 'Weg', b: { d: '', c: 'Ce', old: 'Alt' }, a: 'Ah' };
    const pruned = pruneExtras(english, translation);
    expect(pruned).toEqual({ a: 'Ah', b: { c: 'Ce' }, e: 'Kaputt {x' });
    expect(Object.keys(pruned)).toEqual(['a', 'b', 'e']);
  });

  it("writes a translation in English's shape, flat or nested", () => {
    expect(pruneExtras({ 'a.b': 'B' }, { a: { b: 'Be' } })).toEqual({ 'a.b': 'Be' });
    expect(pruneExtras({ a: { b: 'B', c: 'C' } }, { a: { b: '' } })).toEqual({});
  });
});

describe('completeness', () => {
  it('counts the usable translations per language: present, not empty and not broken, and the safety keys apart', () => {
    const folders = localeFolders(
      [`${FOLDER}/en.json`, `${FOLDER}/de.json`, `${FOLDER}/fr.json`, 'packages/y/locales/en.json'],
      (file) =>
        ({
          [`${FOLDER}/en.json`]: '{ "a": "A", "b": "B {n}", "safety": { "c": "C" } }',
          [`${FOLDER}/de.json`]: '{ "a": "Ah", "b": "Be", "safety": { "c": "Ce" } }',
          [`${FOLDER}/fr.json`]: '{ "a": "", "extra": "X" }',
          'packages/y/locales/en.json': '{ "z": "Z" }',
        })[file] ?? null,
    );
    expect(completeness(folders, brand)).toEqual([
      {
        language: 'de',
        total: 4,
        usable: 2,
        safetyTotal: 1,
        safetyUsable: 1,
        missing: [
          { folder: FOLDER, keys: ['b'] },
          { folder: 'packages/y/locales', keys: ['z'] },
        ],
      },
      {
        language: 'fr',
        total: 4,
        usable: 0,
        safetyTotal: 1,
        safetyUsable: 0,
        missing: [
          { folder: FOLDER, keys: ['a', 'b', 'safety.c'] },
          { folder: 'packages/y/locales', keys: ['z'] },
        ],
      },
    ]);
  });
});

describe('localeFolders', () => {
  it('groups the locale files by folder, English apart, and leaves other files out', () => {
    const files = [
      'a/locales/en.json',
      'a/locales/de.json',
      'b/locales/fr.json',
      'a/locales.json',
      'c/en.json',
    ];
    expect(localeFolders(files, (file) => `${file}!`)).toEqual([
      {
        folder: 'a/locales',
        english: { file: 'a/locales/en.json', text: 'a/locales/en.json!' },
        translations: [{ file: 'a/locales/de.json', text: 'a/locales/de.json!' }],
      },
      {
        folder: 'b/locales',
        english: null,
        translations: [{ file: 'b/locales/fr.json', text: 'b/locales/fr.json!' }],
      },
    ]);
  });
});

describe('pnpm locales:check', () => {
  /** @param {Record<string, unknown>} files */
  const inTempRepo = (files, /** @type {(dir: string) => void} */ body) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'locales-check-'));
    try {
      execFileSync('git', ['init', '-q'], { cwd: dir });
      for (const [file, content] of Object.entries({ 'packages/brand/brand.json': brand, ...files })) {
        mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
        writeFileSync(
          path.join(dir, file),
          typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`,
        );
      }
      body(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  /**
   * @param {string} cwd
   * @param {string[]} [args]
   */
  const run = (cwd, args = []) => {
    const result = spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8' });
    return { status: result.status, output: `${result.stdout}${result.stderr}` };
  };

  it('fails on an error and names the rule, the file and the key; warnings alone pass', () => {
    inTempRepo(
      {
        'app/locales/en.json': { a: { b: 'Delete {name}?' } },
        'app/locales/de.json': { a: { b: 'Löschen?' } },
      },
      (dir) => {
        const { status, output } = run(dir);
        expect(status).toBe(1);
        expect(output).toMatch(/error\s+app\/locales\/de\.json\s+a\.b\s+missingParam: .*\{name\}/);
      },
    );
    inTempRepo(
      { 'app/locales/en.json': { a: 'A' }, 'app/locales/de.json': { a: 'Ah', gone: 'Weg' } },
      (dir) => {
        const { status, output } = run(dir);
        expect(status).toBe(0);
        expect(output).toMatch(/warning\s+app\/locales\/de\.json\s+gone\s+extraKey: /);
      },
    );
  });

  it('--fix removes extra keys and empty strings, and leaves every other file as it was', () => {
    const untouched = '{"a":   "Ah"}';
    inTempRepo(
      {
        'app/locales/en.json': { a: 'A', b: 'B', c: 'C' },
        'app/locales/de.json': { c: 'Ce', gone: 'Weg', a: '' },
        'app/locales/fr.json': untouched,
      },
      (dir) => {
        expect(run(dir, ['--fix']).status).toBe(0);
        expect(readFileSync(path.join(dir, 'app/locales/de.json'), 'utf8')).toBe('{\n  "c": "Ce"\n}\n');
        expect(readFileSync(path.join(dir, 'app/locales/fr.json'), 'utf8')).toBe(untouched);
        expect(JSON.parse(readFileSync(path.join(dir, 'app/locales/en.json'), 'utf8'))).toEqual({
          a: 'A',
          b: 'B',
          c: 'C',
        });
        expect(run(dir).output).not.toMatch(/warning/);
      },
    );
  });

  it('--report prints the share of usable strings and safety keys per language, then what is missing per folder', () => {
    inTempRepo(
      {
        'app/locales/en.json': { a: 'A', b: 'B', safety: { c: 'C' } },
        'app/locales/de.json': { a: 'Ah', b: 'Be', safety: { c: 'Ce' } },
        'app/locales/fr.json': { a: 'Ah' },
      },
      (dir) => {
        const { status, output } = run(dir, ['--report']);
        expect(status).toBe(0);
        expect(output).toMatch(/de\s+100% of 3 strings, safety keys 100% of 1/);
        expect(output).toMatch(/fr\s+33% of 3 strings, safety keys 0% of 1/);
        expect(output).toMatch(/app\/locales\s+fr\s+2 missing, safety keys: safety\.c/);
      },
    );
  });

  it('fails with usage help on an unknown option', () => {
    const { status, output } = run(root, ['--frobnicate']);
    expect(status).toBe(2);
    expect(output).toMatch(/Usage: pnpm locales:check/);
  });

  it("passes the repository's own locale files", () => {
    const { status, output } = run(root);
    expect(output).not.toMatch(/^error/m);
    expect(status).toBe(0);
  });
});

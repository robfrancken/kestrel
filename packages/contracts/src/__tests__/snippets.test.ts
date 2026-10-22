import { describe, expect, it } from 'vitest';

import {
  CORE_METHODS,
  defaultSettings,
  NON_PORTABLE_SETTINGS,
  parseSettingValue,
  parseSnippetFile,
  serializeSnippetFile,
  SNIPPET_BODY_MAX,
  SNIPPET_FILE_MAX_BYTES,
  SNIPPETS_MAX,
  SNIPPETS_TOTAL_BODY_MAX,
  type Snippet,
  type SnippetFileEntry,
} from '../index';

// WP 5.13 PR 1: the snippets library (the setting `snippets.library`) and snippet files (snippets.readFile, .writeFile).

const entry = (over: Partial<SnippetFileEntry> = {}): SnippetFileEntry => ({
  name: 'Select all',
  prefix: 'selall',
  description: '',
  body: 'SELECT * FROM ${1:table} LIMIT ${2:100}',
  ...over,
});

let ids = 0;
const snippet = (over: Partial<Snippet> = {}): Snippet => ({
  ...entry(),
  id: `s${++ids}`,
  connectionId: null,
  ...over,
});

const library = (value: unknown) => () => parseSettingValue('snippets.library', value);

describe('the snippets library (WP 5.13)', () => {
  it('defaults to an empty library that sync carries', () => {
    expect(defaultSettings()['snippets.library']).toEqual([]);
    expect(NON_PORTABLE_SETTINGS).not.toContain('snippets.library');
  });

  it('a library entry parses', () => {
    const value = [snippet(), snippet({ prefix: null, connectionId: 'c1', description: 'Every row' })];
    expect(parseSettingValue('snippets.library', value)).toEqual(value);
  });

  it('refuses a bad entry', () => {
    expect(library([snippet({ prefix: 'sel all' })])).toThrow();
    expect(library([snippet({ prefix: 'a'.repeat(33) })])).toThrow();
    expect(library([snippet({ prefix: '1sel' })])).toThrow();
    expect(library([snippet({ name: '   ' })])).toThrow();
    expect(library([snippet({ name: 'n'.repeat(101) })])).toThrow();
    expect(library([snippet({ description: 'd'.repeat(501) })])).toThrow();
    expect(library([snippet({ body: '' })])).toThrow();
    expect(library([snippet({ body: 'x'.repeat(SNIPPET_BODY_MAX + 1) })])).toThrow();
    expect(library([snippet({ id: '' })])).toThrow();
    expect(library([snippet({ prefix: 'a'.repeat(32), body: 'x'.repeat(SNIPPET_BODY_MAX) })])).not.toThrow();
  });

  it('one prefix per scope, compared without case', () => {
    expect(library([snippet({ prefix: 'sel' }), snippet({ prefix: 'sel' })])).toThrow();
    expect(library([snippet({ prefix: 'sel' }), snippet({ prefix: 'SEL' })])).toThrow();
    expect(
      library([
        snippet({ prefix: 'sel', connectionId: 'c1' }),
        snippet({ prefix: 'sel', connectionId: 'c1' }),
      ]),
    ).toThrow();
    expect(
      library([snippet({ prefix: 'sel' }), snippet({ prefix: 'sel', connectionId: 'c1' })]),
    ).not.toThrow();
    expect(
      library([
        snippet({ prefix: 'sel', connectionId: 'c1' }),
        snippet({ prefix: 'sel', connectionId: 'c2' }),
      ]),
    ).not.toThrow();
    expect(library([snippet({ prefix: null }), snippet({ prefix: null })])).not.toThrow();
  });

  it('refuses two snippets with one id', () => {
    expect(library([snippet({ id: 'x', prefix: 'a' }), snippet({ id: 'x', prefix: 'b' })])).toThrow();
  });

  it('caps the library', () => {
    const many = Array.from({ length: SNIPPETS_MAX + 1 }, () => snippet({ prefix: null }));
    expect(library(many)).toThrow();
    expect(library(many.slice(1))).not.toThrow();
    // 100 bodies of 11,000 characters: each fits, together they pass SNIPPETS_TOTAL_BODY_MAX.
    const heavy = Array.from({ length: 100 }, () => snippet({ prefix: null, body: 'x'.repeat(11_000) }));
    expect(11_000 * 100).toBeGreaterThan(SNIPPETS_TOTAL_BODY_MAX);
    expect(library(heavy)).toThrow();
  });
});

describe('snippet files (WP 5.13)', () => {
  const file = (snippets: unknown[], version: unknown = 1) => JSON.stringify({ version, snippets });

  it('round-trips through serializeSnippetFile and parseSnippetFile, without ids or connections', () => {
    const entries = [entry(), entry({ name: 'Count', prefix: null, body: 'SELECT count(*) FROM ${table}' })];
    const text = serializeSnippetFile(entries);
    expect(text.endsWith('}\n')).toBe(true);
    expect(JSON.parse(text)).toEqual({ version: 1, snippets: entries });
    expect(parseSnippetFile(text)).toEqual({ snippets: entries, skipped: 0 });
    const withIds = JSON.stringify({ version: 1, snippets: [{ ...entry(), id: 's1', connectionId: 'c1' }] });
    expect(parseSnippetFile(withIds).snippets).toEqual([entry()]);
  });

  it('skips entries that do not fit and counts them', () => {
    const text = file([
      entry(),
      { name: 'No body' },
      entry({ prefix: 'has space' }),
      'text',
      entry({ name: 'B' }),
    ]);
    expect(parseSnippetFile(text)).toEqual({ snippets: [entry(), entry({ name: 'B' })], skipped: 3 });
  });

  it('keeps the first SNIPPETS_MAX entries and the bodies under the total', () => {
    const many = Array.from({ length: SNIPPETS_MAX + 2 }, (_, i) => entry({ name: `n${i}`, prefix: null }));
    expect(parseSnippetFile(file(many))).toMatchObject({ skipped: 2 });
    const heavy = Array.from({ length: 100 }, (_, i) =>
      entry({ name: `n${i}`, prefix: null, body: 'x'.repeat(11_000) }),
    );
    const parsed = parseSnippetFile(file(heavy));
    expect(parsed.snippets).toHaveLength(95);
    expect(parsed.skipped).toBe(5);
  });

  it('strips a byte order mark', () => {
    expect(parseSnippetFile(`\uFEFF${file([entry()])}`).snippets).toEqual([entry()]);
  });

  it('refuses text that is not a snippet file', () => {
    for (const text of [
      '{',
      '[]',
      'null',
      file([], 2),
      JSON.stringify({ version: 1 }),
      JSON.stringify({ snippets: [] }),
    ])
      expect(() => parseSnippetFile(text), text).toThrow(
        expect.objectContaining({
          code: 'INVALID_INPUT',
          data: expect.objectContaining({ reason: 'invalidFile' }) as unknown,
        }),
      );
  });

  it('refuses a file over SNIPPET_FILE_MAX_BYTES', () => {
    const text = file([entry({ body: 'é'.repeat(SNIPPET_FILE_MAX_BYTES / 2) })]);
    expect(() => parseSnippetFile(text)).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT', data: { reason: 'tooLarge' } }),
    );
  });

  it('readFile and writeFile take a path and entries', () => {
    const read = CORE_METHODS['snippets.readFile'];
    const write = CORE_METHODS['snippets.writeFile'];
    expect(read.params.parse({ path: '/tmp/s.json' })).toEqual({ path: '/tmp/s.json' });
    expect(() => read.params.parse({ path: '' })).toThrow();
    expect(read.result.parse({ snippets: [entry()], skipped: 0 })).toEqual({
      snippets: [entry()],
      skipped: 0,
    });
    expect(write.params.parse({ path: '/tmp/s.json', snippets: [entry()] })).toMatchObject({
      path: '/tmp/s.json',
    });
    expect(() => write.params.parse({ path: '/tmp/s.json', snippets: [entry({ prefix: 'a b' })] })).toThrow();
    const many = Array.from({ length: SNIPPETS_MAX + 1 }, () => entry());
    expect(() => write.params.parse({ path: '/tmp/s.json', snippets: many })).toThrow();
    expect(read.impl).toBe('5.13');
    expect(write.impl).toBe('5.13');
  });
});

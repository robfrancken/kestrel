import {
  SNIPPET_BODY_MAX,
  SNIPPET_DESCRIPTION_MAX,
  SNIPPET_NAME_MAX,
  SNIPPETS_MAX,
  SNIPPETS_TOTAL_BODY_MAX,
  type Snippet,
  type SnippetFileEntry,
} from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import {
  draftErrors,
  filterSnippets,
  mergeImported,
  removeSnippet,
  upsertSnippet,
  visibleSnippets,
} from '../composables/library';

// The snippets library (WP 5.13, SNIP-1, SNIP-2): one list in the setting snippets.library, each snippet for every
// connection or one. These are the pure rules the panel, the dialog and import share.

const snippet = (id: string, extra: Partial<Snippet> = {}): Snippet => ({
  id,
  name: `Snippet ${id}`,
  prefix: id,
  description: '',
  body: 'SELECT 1',
  connectionId: null,
  ...extra,
});
const entry = (name: string, prefix: string | null, body = 'SELECT 1'): SnippetFileEntry => ({
  name,
  prefix,
  description: '',
  body,
});

describe('visibleSnippets', () => {
  const library = [
    snippet('b', { name: 'Beta' }),
    snippet('mine', { connectionId: 'c1', name: 'Mine' }),
    snippet('a', { name: 'alpha' }),
    snippet('other', { connectionId: 'deleted-or-other' }),
  ];

  it('groups this connection and all connections, by name, and hides other connections', () => {
    expect(visibleSnippets(library, 'c1')).toEqual({
      connection: [library[1]],
      global: [library[2], library[0]],
    });
  });

  it('shows only all-connection snippets without a connection', () => {
    expect(visibleSnippets(library, null)).toEqual({ connection: [], global: [library[2], library[0]] });
  });
});

describe('filterSnippets', () => {
  it('matches name, prefix and description, ignoring case', () => {
    const list = [
      snippet('selall', { name: 'Select all' }),
      snippet('cnt', { name: 'Count', description: 'How MANY rows' }),
    ];
    expect(filterSnippets(list, 'SELECT').map((s) => s.id)).toEqual(['selall']);
    expect(filterSnippets(list, 'cnt').map((s) => s.id)).toEqual(['cnt']);
    expect(filterSnippets(list, 'many').map((s) => s.id)).toEqual(['cnt']);
    expect(filterSnippets(list, '  ')).toEqual(list);
  });
});

describe('upsertSnippet', () => {
  it('adds a new snippet and replaces one with the same id', () => {
    const added = upsertSnippet([snippet('a')], snippet('b'));
    expect(added).toEqual({ ok: true, library: [snippet('a'), snippet('b')] });
    const changed = upsertSnippet([snippet('a'), snippet('b')], snippet('a', { name: 'New name' }));
    expect(changed).toEqual({ ok: true, library: [snippet('a', { name: 'New name' }), snippet('b')] });
  });

  it('refuses a prefix taken in the same scope, ignoring case, but not in another scope', () => {
    const library = [snippet('a', { prefix: 'sel' })];
    expect(upsertSnippet(library, snippet('b', { prefix: 'SEL' }))).toEqual({
      ok: false,
      error: 'prefixTaken',
    });
    expect(upsertSnippet(library, snippet('b', { prefix: 'sel', connectionId: 'c1' })).ok).toBe(true);
    expect(upsertSnippet(library, snippet('a', { prefix: 'sel', name: 'Same one' })).ok).toBe(true);
    expect(upsertSnippet(library, snippet('b', { prefix: null })).ok).toBe(true);
  });

  it('refuses the 501st snippet and a library past the body cap', () => {
    const full = Array.from({ length: SNIPPETS_MAX }, (_, i) => snippet(`s${i}`));
    expect(upsertSnippet(full, snippet('one-more'))).toEqual({ ok: false, error: 'full' });
    const big = [snippet('a', { body: 'x'.repeat(SNIPPETS_TOTAL_BODY_MAX - 5) })];
    expect(upsertSnippet(big, snippet('b', { body: 'x'.repeat(6) }))).toEqual({
      ok: false,
      error: 'tooLarge',
    });
  });
});

describe('removeSnippet', () => {
  it('removes by id', () => {
    expect(removeSnippet([snippet('a'), snippet('b')], 'a')).toEqual([snippet('b')]);
  });
});

describe('mergeImported', () => {
  let n = 0;
  const newId = () => `new-${++n}`;

  it('adds entries to the chosen scope and skips prefixes taken there, counting both', () => {
    n = 0;
    const library = [snippet('sel', { prefix: 'sel' })];
    const result = mergeImported(
      library,
      [entry('Select', 'SEL'), entry('Count', 'cnt'), entry('Count again', 'CNT'), entry('No prefix', null)],
      null,
      newId,
    );
    expect(result.added).toBe(2);
    expect(result.skipped).toBe(2);
    expect(result.library.slice(1)).toEqual([
      { ...entry('Count', 'cnt'), id: 'new-1', connectionId: null },
      { ...entry('No prefix', null), id: 'new-2', connectionId: null },
    ]);
  });

  it('a prefix taken globally is free for one connection', () => {
    const result = mergeImported([snippet('sel', { prefix: 'sel' })], [entry('Select', 'sel')], 'c1', newId);
    expect(result).toMatchObject({ added: 1, skipped: 0 });
    expect(result.library[1]).toMatchObject({ prefix: 'sel', connectionId: 'c1' });
  });

  it('stops at the 500 cap and the body cap', () => {
    const almost = Array.from({ length: SNIPPETS_MAX - 1 }, (_, i) => snippet(`s${i}`, { prefix: null }));
    expect(mergeImported(almost, [entry('A', null), entry('B', null)], null, newId)).toMatchObject({
      added: 1,
      skipped: 1,
    });
    const heavy = [snippet('h', { body: 'x'.repeat(SNIPPETS_TOTAL_BODY_MAX - 10) })];
    expect(
      mergeImported(heavy, [entry('Big', null, 'y'.repeat(11)), entry('Small', null, 'z')], null, newId),
    ).toMatchObject({ added: 1, skipped: 1 });
  });
});

describe('draftErrors', () => {
  const draft = { name: 'Select all', prefix: 'selall', description: '', body: 'SELECT 1' };

  it('accepts a valid draft, and an empty prefix', () => {
    expect(draftErrors(draft)).toEqual({});
    expect(draftErrors({ ...draft, prefix: '' })).toEqual({});
  });

  it('names each field the contract would refuse', () => {
    expect(draftErrors({ name: '   ', prefix: '9lives', description: '', body: '' })).toEqual({
      name: 'nameRequired',
      prefix: 'prefixInvalid',
      body: 'bodyRequired',
    });
    expect(
      draftErrors({
        name: 'n'.repeat(SNIPPET_NAME_MAX + 1),
        prefix: 'a'.repeat(33),
        description: 'd'.repeat(SNIPPET_DESCRIPTION_MAX + 1),
        body: 'b'.repeat(SNIPPET_BODY_MAX + 1),
      }),
    ).toEqual({
      name: 'nameTooLong',
      prefix: 'prefixInvalid',
      description: 'aboutTooLong',
      body: 'bodyTooLong',
    });
    expect(draftErrors({ ...draft, prefix: 'has space' })).toEqual({ prefix: 'prefixInvalid' });
  });
});

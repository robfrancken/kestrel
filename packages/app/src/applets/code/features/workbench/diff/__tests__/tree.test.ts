import type { CodeProperty, CodeValueNode } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { diffValues, type TreeDiff } from '../tree';

// Query-lens design §6.2 "Result and dumps" and the plan's Review Focus 4: keys, list indexes and model lists matched
// by `class#key`, the PHP object id ignored, unchanged subtrees collapsed, changed scalars shown old → new.

type ArrayNode = Extract<CodeValueNode, { type: 'array' }>;
type ModelNode = Extract<CodeValueNode, { type: 'model' }>;

const int = (value: number): CodeValueNode => ({ type: 'int', value: String(value) });
const str = (value: string): CodeValueNode => ({
  type: 'string',
  value,
  length: value.length,
  truncated: false,
});

function list(values: CodeValueNode[]): ArrayNode {
  return {
    type: 'array',
    count: values.length,
    list: true,
    items: values.map((value, key) => ({ key, value })),
    truncated: false,
  };
}

function map(entries: Record<string, CodeValueNode>): CodeValueNode {
  const items = Object.entries(entries).map(([key, value]) => ({ key, value }));
  return { type: 'array', count: items.length, list: false, items, truncated: false };
}

function object(className: string, properties: CodeProperty[], id = 1): CodeValueNode {
  return { type: 'object', class: className, id, properties, truncated: false };
}

/** A `App\Models\User` with its attributes and relations; `id` is PHP's spl_object_id. */
function user(
  key: number | null,
  attributes: Record<string, CodeValueNode>,
  { id = 1, relations = {} }: { id?: number; relations?: Record<string, CodeValueNode> } = {},
): ModelNode {
  return {
    type: 'model',
    class: 'App\\Models\\User',
    id,
    key,
    exists: true,
    attributes: Object.entries(attributes).map(([name, value]) => ({ key: name, value })),
    relations: Object.entries(relations).map(([name, value]) => ({ key: name, value })),
    truncated: false,
  };
}

function collection(values: CodeValueNode[], id = 1): CodeValueNode {
  return {
    type: 'collection',
    class: 'Illuminate\\Database\\Eloquent\\Collection',
    id,
    count: values.length,
    items: values.map((value, key) => ({ key, value })),
    truncated: false,
  };
}

/** The entries of a `children` diff as [key, kind] pairs (with the group when there is one). */
function kinds(diff: TreeDiff | null): Array<[string | number, string] | [string | number, string, string]> {
  if (diff?.kind !== 'children') throw new Error(`expected children, got ${diff?.kind ?? 'null'}`);
  return diff.entries.map((entry) =>
    entry.group === undefined ? [entry.key, entry.diff.kind] : [entry.key, entry.group, entry.diff.kind],
  );
}

describe('diffValues: the two sides', () => {
  it('is null only when neither side has a value', () => {
    expect(diffValues(null, null)).toBeNull();
    expect(diffValues(null, int(1))).toEqual({ kind: 'added', after: int(1) });
    expect(diffValues(int(1), null)).toEqual({ kind: 'removed', before: int(1) });
  });

  it('shows a changed scalar as old → new', () => {
    expect(diffValues(int(3), int(2))).toEqual({ kind: 'changed', before: int(3), after: int(2) });
    expect(diffValues(str('draft'), str('sent'))).toEqual({
      kind: 'changed',
      before: str('draft'),
      after: str('sent'),
    });
  });

  it('shows a value of another type as changed', () => {
    expect(diffValues(int(1), str('1'))).toEqual({ kind: 'changed', before: int(1), after: str('1') });
    expect(diffValues(list([int(1)]), int(1))).toMatchObject({ kind: 'changed' });
  });

  it('shows an object or a model of another class as changed', () => {
    const before = object('App\\Data\\Draft', [{ name: 'title', visibility: 'public', value: str('a') }]);
    const after = object('App\\Data\\Post', [{ name: 'title', visibility: 'public', value: str('a') }]);
    expect(diffValues(before, after)).toEqual({ kind: 'changed', before, after });
    const post = { ...user(1, { name: str('Ada') }), class: 'App\\Models\\Post' };
    expect(diffValues(user(1, { name: str('Ada') }), post)).toMatchObject({ kind: 'changed' });
  });

  it('compares the scalars that carry more than a value field by all their fields', () => {
    const date = (iso: string, timezone = 'UTC'): CodeValueNode => ({
      type: 'date',
      class: 'Carbon\\Carbon',
      iso,
      timezone,
    });
    expect(diffValues(date('2026-10-19T10:00:00Z'), date('2026-10-19T10:00:00Z'))?.kind).toBe('same');
    expect(
      diffValues(date('2026-10-19T10:00:00Z'), date('2026-10-19T10:00:00Z', 'Europe/Amsterdam'))?.kind,
    ).toBe('changed');
    const cut = { type: 'string', value: 'abc', length: 20_000, truncated: true } as const;
    expect(diffValues(cut, { ...cut, length: 30_000 })?.kind).toBe('changed');
  });
});

describe('diffValues: unchanged subtrees', () => {
  it('comes back as one same node for an unchanged tree, holding the newer value', () => {
    const tree = map({ users: list([user(1, { name: str('Ada') })]), total: int(1) });
    const again = map({ users: list([user(1, { name: str('Ada') })]), total: int(1) });
    expect(diffValues(tree, again)).toEqual({ kind: 'same', node: again });
  });

  it('collapses the unchanged parts of a changed tree', () => {
    const before = map({ users: list([user(1, { name: str('Ada') })]), total: int(1) });
    const after = map({ users: list([user(1, { name: str('Ada') })]), total: int(2) });
    expect(kinds(diffValues(before, after))).toEqual([
      ['users', 'same'],
      ['total', 'changed'],
    ]);
  });

  it('ignores the PHP object id everywhere in the tree', () => {
    const before = object('App\\Data\\Report', [
      { name: 'owner', visibility: 'public', value: user(1, { name: str('Ada') }, { id: 11 }) },
      {
        name: 'rows',
        visibility: 'protected',
        value: collection([user(2, { name: str('Bo') }, { id: 12 })], 13),
      },
    ]);
    const after = object(
      'App\\Data\\Report',
      [
        { name: 'owner', visibility: 'public', value: user(1, { name: str('Ada') }, { id: 91 }) },
        {
          name: 'rows',
          visibility: 'protected',
          value: collection([user(2, { name: str('Bo') }, { id: 92 })], 93),
        },
      ],
      94,
    );
    expect(diffValues(before, after)).toEqual({ kind: 'same', node: after });
  });

  it('shows a container whose head alone changed as children, every entry the same', () => {
    const before = list([int(1), int(2)]);
    const after = { ...list([int(1), int(2)]), truncated: true };
    expect(kinds(diffValues(before, after))).toEqual([
      [0, 'same'],
      [1, 'same'],
    ]);
    const saved = user(1, { name: str('Ada') });
    const deleted = { ...saved, exists: false };
    expect(kinds(diffValues(saved, deleted))).toEqual([['name', 'attribute', 'same']]);
  });
});

describe('diffValues: matching entries', () => {
  it('matches map keys, with added keys and removed ones after the key that preceded them', () => {
    const before = map({ a: int(1), b: int(2), c: int(3) });
    const after = map({ a: int(1), c: int(4), d: int(5) });
    const diff = diffValues(before, after);
    expect(kinds(diff)).toEqual([
      ['a', 'same'],
      ['b', 'removed'],
      ['c', 'changed'],
      ['d', 'added'],
    ]);
    expect(diff).toMatchObject({
      entries: [
        {},
        { diff: { kind: 'removed', before: int(2) } },
        { diff: { kind: 'changed', before: int(3), after: int(4) } },
        { diff: { kind: 'added', after: int(5) } },
      ],
    });
  });

  it('puts a removed key that led the map first', () => {
    expect(kinds(diffValues(map({ a: int(1), b: int(2) }), map({ b: int(2) })))).toEqual([
      ['a', 'removed'],
      ['b', 'same'],
    ]);
  });

  it('shows a change at every later index when list items move', () => {
    // 'x' moved from the front to the back: each index now holds its neighbour's value.
    const before = list([str('x'), str('a'), str('b')]);
    const after = list([str('a'), str('b'), str('x')]);
    expect(kinds(diffValues(before, after))).toEqual([
      [0, 'changed'],
      [1, 'changed'],
      [2, 'changed'],
    ]);
    expect(kinds(diffValues(list([str('b'), str('c')]), list([str('a'), str('b'), str('c')])))).toEqual([
      [0, 'changed'],
      [1, 'changed'],
      [2, 'added'],
    ]);
  });

  it('matches object properties by name', () => {
    const before = object('App\\Data\\Draft', [
      { name: 'title', visibility: 'public', value: str('Hi') },
      { name: 'body', visibility: 'protected', value: str('…') },
    ]);
    const after = object('App\\Data\\Draft', [
      { name: 'body', visibility: 'protected', value: str('…') },
      { name: 'title', visibility: 'public', value: str('Hello') },
    ]);
    expect(kinds(diffValues(before, after))).toEqual([
      ['body', 'property', 'same'],
      ['title', 'property', 'changed'],
    ]);
  });

  it("doesn't lose a property's change of visibility", () => {
    const before = object('App\\Data\\Draft', [{ name: 'title', visibility: 'public', value: str('Hi') }]);
    const after = object('App\\Data\\Draft', [{ name: 'title', visibility: 'private', value: str('Hi') }]);
    expect(kinds(diffValues(before, after))).toEqual([
      ['title', 'property', 'removed'],
      ['title', 'property', 'added'],
    ]);
  });

  it("keeps a model's attribute and relation of one name apart", () => {
    const author = user(7, { name: str('Ada') });
    const before = user(1, { author: int(7) }, { relations: { author } });
    const after = user(1, { author: int(8) }, { relations: { author } });
    expect(kinds(diffValues(before, after))).toEqual([
      ['author', 'attribute', 'changed'],
      ['author', 'relation', 'same'],
    ]);
  });
});

describe('diffValues: lists of models', () => {
  const ada = (id = 1): CodeValueNode => user(1, { name: str('Ada') }, { id });
  const bo = (id = 2): CodeValueNode => user(2, { name: str('Bo') }, { id });
  const cy = (id = 3): CodeValueNode => user(3, { name: str('Cy') }, { id });

  it('matches models by class#key, so a reordered list of models is the same', () => {
    const after = list([cy(31), ada(32), bo(33)]);
    expect(diffValues(list([ada(), bo(), cy()]), after)).toEqual({ kind: 'same', node: after });
    const reordered = collection([bo(), ada()], 9);
    expect(diffValues(collection([ada(), bo()]), reordered)).toEqual({ kind: 'same', node: reordered });
  });

  it("reports a changed model under the newer list's key, and the others as the same", () => {
    const renamed = user(1, { name: str('Ada L.') });
    const diff = diffValues(list([ada(), bo(), cy()]), list([bo(), cy(), renamed]));
    expect(kinds(diff)).toEqual([
      [0, 'same'],
      [1, 'same'],
      [2, 'children'],
    ]);
    expect(diff).toMatchObject({
      entries: [
        {},
        {},
        { diff: { entries: [{ key: 'name', group: 'attribute', diff: { kind: 'changed' } }] } },
      ],
    });
  });

  it('reports an added model under its new key and a removed one under its old key', () => {
    expect(kinds(diffValues(list([ada(), bo()]), list([bo(), cy()])))).toEqual([
      [0, 'removed'],
      [0, 'same'],
      [1, 'added'],
    ]);
  });

  it('matches one model twice in a list occurrence by occurrence', () => {
    expect(kinds(diffValues(list([ada(), bo(), ada()]), list([ada(), bo()])))).toEqual([
      [0, 'same'],
      [1, 'same'],
      [2, 'removed'],
    ]);
  });

  it('falls back to indexes when an item is not a model with a key', () => {
    const fresh = user(null, { name: str('Dee') });
    expect(kinds(diffValues(list([ada(), bo(), fresh]), list([bo(), ada(), fresh])))).toEqual([
      [0, 'children'],
      [1, 'children'],
      [2, 'same'],
    ]);
  });
});

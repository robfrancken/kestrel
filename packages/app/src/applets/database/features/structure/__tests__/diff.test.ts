import type { ColumnDef, TableStructure } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { diffDraft, draftOf, emptyColumn, specFor, typeText, type TableDraft } from '../composables/diff';

// WP 2.4 item 2 (review focus 1): form edits produce exactly the right TableChange[], and nothing else.

function column(name: string, extra: Partial<ColumnDef> = {}): ColumnDef {
  return {
    name,
    ordinal: 1,
    dataType: 'integer',
    baseType: 'integer',
    length: null,
    precision: null,
    scale: null,
    nullable: false,
    default: null,
    autoIncrement: false,
    identity: null,
    generated: null,
    comment: null,
    collation: null,
    enumValues: null,
    isPrimaryKey: false,
    foreignKey: null,
    ...extra,
  };
}

const TABLE: TableStructure = {
  ref: { connectionId: 'c', database: 'shop', schema: 'public', name: 'orders', kind: 'table' },
  columns: [
    column('id', { isPrimaryKey: true, autoIncrement: true }),
    column('customer_id'),
    column('email', {
      dataType: 'character varying(255)',
      baseType: 'varchar',
      length: 255,
      nullable: true,
      default: "'none'::character varying",
    }),
    column('note', { dataType: 'text', baseType: 'text', nullable: true, comment: 'free text' }),
    column('total', {
      dataType: 'numeric(10,2)',
      baseType: 'numeric',
      precision: 10,
      scale: 2,
      generated: null,
    }),
  ],
  primaryKey: ['id'],
  indexes: [
    {
      name: 'orders_pkey',
      columns: [{ name: 'id', expression: null, order: null }],
      unique: true,
      primary: true,
      method: 'btree',
      where: null,
    },
    {
      name: 'orders_email_key',
      columns: [{ name: 'email', expression: null, order: null }],
      unique: true,
      primary: false,
      method: 'btree',
      where: null,
    },
    {
      name: 'orders_customer_idx',
      columns: [{ name: 'customer_id', expression: null, order: 'desc' }],
      unique: false,
      primary: false,
      method: 'btree',
      where: null,
    },
  ],
  foreignKeys: [
    {
      name: 'orders_customer_id_fkey',
      columns: ['customer_id'],
      referencedSchema: 'public',
      referencedTable: 'customers',
      referencedColumns: ['id'],
      onUpdate: 'noAction',
      onDelete: 'cascade',
    },
  ],
  referencedBy: [],
  checks: [{ name: 'orders_total_check', expression: '(total >= 0)' }],
  uniques: [{ name: 'orders_email_key', columns: ['email'] }],
  triggers: [],
  comment: 'Orders',
  info: {},
  definition: null,
};

function setup(): { base: TableDraft; draft: TableDraft } {
  const base = draftOf(TABLE);
  return { base, draft: structuredClone(base) };
}

const col = (draft: TableDraft, name: string) => {
  const found = draft.columns.find((c) => c.original === name);
  if (!found) throw new Error(name);
  return found;
};

describe('diffDraft', () => {
  it('produces nothing for an unchanged form, including whitespace-only edits', () => {
    const { base, draft } = setup();
    expect(diffDraft(base, draft)).toEqual([]);
    col(draft, 'note').comment = 'free text  ';
    col(draft, 'email').name = ' email ';
    draft.comment = 'Orders ';
    expect(diffDraft(base, draft)).toEqual([]);
  });

  it('does not alter a column whose type was picked again with the same parameters', () => {
    const { base, draft } = setup();
    const email = col(draft, 'email');
    email.type = { base: 'varchar', length: 255, precision: null, scale: null, raw: null };
    expect(diffDraft(base, draft)).toEqual([]);
  });

  it('adds a column', () => {
    const { base, draft } = setup();
    const added = emptyColumn('shipped_at');
    added.type = { base: 'timestamptz', length: null, precision: null, scale: null, raw: null };
    added.default = { kind: 'expression', sql: 'now()' };
    draft.columns.push(added);
    expect(diffDraft(base, draft).map((s) => s.change)).toEqual([
      {
        kind: 'addColumn',
        column: {
          name: 'shipped_at',
          dataType: 'timestamptz',
          nullable: true,
          default: { kind: 'expression', sql: 'now()' },
          autoIncrement: false,
          comment: null,
          collation: null,
        },
      },
    ]);
  });

  it('alters a column with its full new definition', () => {
    const { base, draft } = setup();
    const email = col(draft, 'email');
    email.type = { base: 'varchar', length: 320, precision: null, scale: null, raw: null };
    email.nullable = false;
    email.default = { kind: 'null' };
    expect(diffDraft(base, draft).map((s) => s.change)).toEqual([
      {
        kind: 'alterColumn',
        name: 'email',
        column: {
          name: 'email',
          dataType: 'varchar(320)',
          nullable: false,
          default: { kind: 'null' },
          autoIncrement: false,
          comment: null,
          collation: null,
        },
      },
    ]);
  });

  it('renames a column, then alters it by its new name', () => {
    const { base, draft } = setup();
    const note = col(draft, 'note');
    note.name = 'notes';
    note.comment = '';
    expect(diffDraft(base, draft).map((s) => s.change)).toEqual([
      { kind: 'renameColumn', name: 'note', newName: 'notes' },
      expect.objectContaining({ kind: 'alterColumn', name: 'notes' }),
    ]);
  });

  it('drops a column, ignoring other edits to it', () => {
    const { base, draft } = setup();
    const note = col(draft, 'note');
    note.name = 'whatever';
    note.dropped = true;
    expect(diffDraft(base, draft).map((s) => s.change)).toEqual([{ kind: 'dropColumn', name: 'note' }]);
  });

  it('sets literal and expression defaults', () => {
    const { base, draft } = setup();
    col(draft, 'customer_id').default = { kind: 'literal', value: 7 };
    col(draft, 'note').default = { kind: 'expression', sql: "''" };
    const changes = diffDraft(base, draft).map((s) => s.change);
    expect(changes).toHaveLength(2);
    expect(changes[0]).toMatchObject({ column: { default: { kind: 'literal', value: 7 } } });
    expect(changes[1]).toMatchObject({ column: { default: { kind: 'expression', sql: "''" } } });
  });

  it('changes the primary key through the key toggle, keeping renamed key columns', () => {
    const { base, draft } = setup();
    col(draft, 'customer_id').primaryKey = true;
    expect(diffDraft(base, draft).map((s) => s.change)).toEqual([
      { kind: 'setPrimaryKey', columns: ['id', 'customer_id'] },
    ]);
    const renamed = setup();
    col(renamed.draft, 'id').name = 'order_id';
    expect(diffDraft(renamed.base, renamed.draft).map((s) => s.change)).toEqual([
      { kind: 'renameColumn', name: 'id', newName: 'order_id' },
    ]);
    const none = setup();
    col(none.draft, 'id').primaryKey = false;
    expect(diffDraft(none.base, none.draft).map((s) => s.change)).toEqual([
      { kind: 'setPrimaryKey', columns: null },
    ]);
  });

  it('adds, drops and replaces indexes; the key and unique-constraint indexes are not listed', () => {
    const { base, draft } = setup();
    expect(draft.indexes.map((i) => i.name)).toEqual(['orders_customer_idx']);
    const index = draft.indexes[0];
    if (!index) throw new Error('index');
    index.where = 'customer_id IS NOT NULL';
    draft.indexes.push({
      key: 'new-index',
      original: null,
      name: '',
      columns: [{ name: null, expression: 'lower(email)', order: null }],
      unique: true,
      method: '',
      where: '',
      concurrently: true,
      dropped: false,
    });
    expect(diffDraft(base, draft).map((s) => s.change)).toEqual([
      { kind: 'dropIndex', name: 'orders_customer_idx' },
      {
        kind: 'addIndex',
        index: {
          name: 'orders_customer_idx',
          columns: [{ name: 'customer_id', order: 'desc' }],
          unique: false,
          method: 'btree',
          where: 'customer_id IS NOT NULL',
        },
      },
      {
        kind: 'addIndex',
        index: { name: null, columns: [{ expression: 'lower(email)' }], unique: true, concurrently: true },
      },
    ]);
    const dropped = setup();
    const only = dropped.draft.indexes[0];
    if (only) only.dropped = true;
    expect(diffDraft(dropped.base, dropped.draft).map((s) => s.change)).toEqual([
      { kind: 'dropIndex', name: 'orders_customer_idx' },
    ]);
  });

  it('adds, drops and replaces foreign keys', () => {
    const { base, draft } = setup();
    const fk = draft.foreignKeys[0];
    if (!fk) throw new Error('fk');
    fk.onDelete = 'setNull';
    expect(diffDraft(base, draft).map((s) => s.change)).toEqual([
      { kind: 'dropForeignKey', name: 'orders_customer_id_fkey' },
      {
        kind: 'addForeignKey',
        foreignKey: {
          name: 'orders_customer_id_fkey',
          columns: ['customer_id'],
          referencedSchema: 'public',
          referencedTable: 'customers',
          referencedColumns: ['id'],
          onUpdate: 'noAction',
          onDelete: 'setNull',
        },
      },
    ]);
    fk.dropped = true;
    expect(diffDraft(base, draft).map((s) => s.change)).toEqual([
      { kind: 'dropForeignKey', name: 'orders_customer_id_fkey' },
    ]);
  });

  it('adds and drops checks and unique constraints', () => {
    const { base, draft } = setup();
    const check = draft.checks[0];
    const unique = draft.uniques[0];
    if (!check || !unique) throw new Error('constraints');
    check.dropped = true;
    unique.dropped = true;
    draft.checks.push({
      key: 'k-new',
      original: null,
      name: '',
      expression: 'total < 1000000',
      dropped: false,
    });
    draft.uniques.push({
      key: 'u-new',
      original: null,
      name: 'orders_note_key',
      columns: ['note'],
      dropped: false,
    });
    expect(diffDraft(base, draft).map((s) => s.change)).toEqual([
      { kind: 'dropCheck', name: 'orders_total_check' },
      { kind: 'dropUnique', name: 'orders_email_key' },
      { kind: 'addUnique', name: 'orders_note_key', columns: ['note'] },
      { kind: 'addCheck', name: null, expression: 'total < 1000000' },
    ]);
  });

  it('changes and clears the table comment', () => {
    const { base, draft } = setup();
    draft.comment = 'All orders';
    expect(diffDraft(base, draft).map((s) => s.change)).toEqual([
      { kind: 'setComment', comment: 'All orders' },
    ]);
    draft.comment = '';
    expect(diffDraft(base, draft).map((s) => s.change)).toEqual([{ kind: 'setComment', comment: null }]);
  });

  it('positions an added column with `after` only where columns can be reordered', () => {
    const { base, draft } = setup();
    const added = emptyColumn('code');
    added.type = { base: 'text', length: null, precision: null, scale: null, raw: null };
    draft.columns.splice(1, 0, added);
    expect(diffDraft(base, draft, { columnReorder: true })[0]?.change).toMatchObject({ after: 'id' });
    expect(diffDraft(base, draft, { columnReorder: false })[0]?.change).not.toHaveProperty('after');
    draft.columns.splice(1, 1);
    draft.columns.unshift(added);
    expect(diffDraft(base, draft, { columnReorder: true })[0]?.change).toMatchObject({ after: null });
    draft.columns.shift();
    draft.columns.push(added);
    expect(diffDraft(base, draft, { columnReorder: true })[0]?.change).not.toHaveProperty('after');
  });

  it('gives each change the id of the edit that made it', () => {
    const { base, draft } = setup();
    const note = col(draft, 'note');
    note.name = 'notes';
    note.nullable = false;
    draft.comment = 'x';
    const ids = diffDraft(base, draft).map((s) => s.id);
    expect(ids).toEqual([`column:${note.key}:rename`, `column:${note.key}:alter`, 'comment']);
  });
});

describe('types', () => {
  const types = [
    { name: 'varchar', category: 'text' as const, params: 'length' as const, aliases: ['character varying'] },
    {
      name: 'numeric',
      category: 'numeric' as const,
      params: 'precisionScale' as const,
      aliases: ['decimal'],
    },
  ];

  it('finds a spec by name or alias, ignoring case', () => {
    expect(specFor(types, 'DECIMAL')?.name).toBe('numeric');
    expect(specFor(types, 'character varying')?.name).toBe('varchar');
    expect(specFor(types, 'nope')).toBeUndefined();
  });

  it('writes the type text from its parameters', () => {
    expect(typeText({ base: 'numeric', length: null, precision: 12, scale: 3, raw: null })).toBe(
      'numeric(12,3)',
    );
    expect(typeText({ base: 'varchar', length: 40, precision: null, scale: null, raw: null })).toBe(
      'varchar(40)',
    );
    expect(typeText({ base: 'text', length: null, precision: null, scale: null, raw: null })).toBe('text');
    expect(
      typeText({ base: 'x', length: 1, precision: null, scale: null, raw: 'character varying(1)' }),
    ).toBe('character varying(1)');
  });
});

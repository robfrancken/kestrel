import { DIFF_DDL_MAX_BYTES, type DiffOptions } from '@suite/contracts';
import { splitStatements } from '@suite/sql-tools';
import { describe, expect, it } from 'vitest';

import { checkedItems, clipDdl } from '#core/diff';
import diff from '#core/handlers/diff';
import type { HandlerContext } from '#core/server/handlers';
import type { CoreServices } from '#core/services';
import { windowA } from '../runtime/fakes';
import { setupScopes, type ScopesSetup } from './fake-scopes';
import { OPTIONS, summary } from './models';

// diff.compare and diff.script (WP 5.12 §2.6, §8 Task 3.5) on two schemas of one FakeDriver connection.

const ctx = (setup: ScopesSetup): HandlerContext => ({
  signal: new AbortController().signal,
  origin: windowA,
  services: setup.runtime as unknown as CoreServices,
});

async function compared(options: Partial<DiffOptions> = {}) {
  const setup = await setupScopes();
  const scope = (schema: string) => ({ connectionId: 'conn-1', database: setup.database, schema });
  const result = await diff['diff.compare']!(
    { source: scope('staging'), target: scope('public'), options: { ...OPTIONS, ...options } },
    ctx(setup),
  );
  return {
    setup,
    result: result as Awaited<ReturnType<NonNullable<(typeof diff)['diff.compare']>>> & { diffId: string },
  };
}

describe('diff.compare', () => {
  it('compares two schemas and holds the result under a random id', async () => {
    const { result } = await compared();
    expect(result.diffId).toMatch(/^[0-9a-f-]{36}$/);
    expect(result.engine).toBe('fake');
    expect(Number.isNaN(Date.parse(result.comparedAt))).toBe(false);
    expect(summary(result)).toEqual([
      'table:added:audit',
      'table:changed:people',
      'column:added:phone',
      'view:added:people_view',
    ]);
    expect(result.warnings).toBeUndefined();
  });

  it('says what it leaves out', async () => {
    const { result } = await compared({ ignoreGrants: false });
    expect(result.warnings).toEqual(['Grants are not compared yet.']);
  });
});

describe('diff.script', () => {
  it('scripts the selection as SQL that splits back into its statements, and as a Laravel migration', async () => {
    const { setup, result } = await compared();
    const selection = result.items.map((i) => i.id);
    const sql = (await diff['diff.script']!({ diffId: result.diffId, selection }, ctx(setup))) as {
      text: string;
      statements: string[];
      transactional: boolean;
      destructiveItemIds: string[];
    };
    expect(sql.statements.length).toBe(3);
    expect(sql.transactional).toBe(true);
    expect(sql.destructiveItemIds).toEqual([]);
    expect(splitStatements(sql.text, 'postgres').map((s) => s.text.trim())).toEqual(
      sql.statements.map((s) => s.trim()),
    );
    const laravel = (await diff['diff.script']!(
      { diffId: result.diffId, selection, format: 'laravel' } as never,
      ctx(setup),
    )) as {
      text: string;
    };
    expect(laravel.text).toContain('DB::unprepared(');
  });

  it('refuses an unknown item, and a diff it no longer holds', async () => {
    const { setup, result } = await compared();
    await expect(
      diff['diff.script']!({ diffId: result.diffId, selection: ['i99'] }, ctx(setup)),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'unknownDiffItem' },
    });
    await expect(
      diff['diff.script']!({ diffId: crypto.randomUUID(), selection: ['i1'] }, ctx(setup)),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
      data: { reason: 'diffExpired' },
    });
  });
});

describe('diff.apply', () => {
  it('stays pending until PR 5', async () => {
    const { setup, result } = await compared();
    await expect(
      diff['diff.apply']!({ diffId: result.diffId, selection: ['i1'] }, ctx(setup)),
    ).rejects.toMatchObject({
      code: 'UNSUPPORTED',
    });
  });
});

describe('checkedItems', () => {
  const item = (id: string, ddl: string) => ({
    id,
    kind: 'view' as const,
    change: 'added' as const,
    name: id,
    parentId: null,
    sourceDdl: ddl,
    targetDdl: null,
    destructive: false,
  });
  const limits = { items: 3, bytes: 1000, itemBytes: 100 };

  it('counts the full DDL the core holds, not the clipped DDL it sends', () => {
    const big = 'x'.repeat(600);
    expect(() => checkedItems([item('i1', big), item('i2', big)], limits)).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT', data: { reason: 'diffTooLarge' } }),
    );
    const [sent] = checkedItems([item('i1', big)], limits);
    expect(Buffer.byteLength(sent?.sourceDdl ?? '')).toBeLessThanOrEqual(100);
  });

  it('refuses more items than a diff holds', () => {
    const four = ['i1', 'i2', 'i3', 'i4'].map((id) => item(id, 'CREATE VIEW v AS SELECT 1'));
    expect(() => checkedItems(four, limits)).toThrow(
      expect.objectContaining({ data: { reason: 'diffTooLarge' } }),
    );
  });
});

describe('clipDdl', () => {
  it('cuts display DDL past the per-item cap, and leaves the rest alone', () => {
    expect(clipDdl('CREATE VIEW v AS SELECT 1')).toBe('CREATE VIEW v AS SELECT 1');
    expect(clipDdl(null)).toBeNull();
    const long = `-- ${'é'.repeat(DIFF_DDL_MAX_BYTES)}`;
    const clipped = clipDdl(long) ?? '';
    expect(Buffer.byteLength(clipped)).toBeLessThanOrEqual(DIFF_DDL_MAX_BYTES);
    expect(clipped.endsWith('…')).toBe(true);
  });
});

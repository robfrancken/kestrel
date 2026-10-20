import { describe, expect, it } from 'vitest';

import {
  ConfirmationRequiredSchema,
  CORE_METHODS,
  DIFF_DDL_MAX_BYTES,
  DIFF_DDL_TOTAL_MAX_BYTES,
  DIFF_ITEMS_MAX,
  DIFF_SELECTION_MAX,
  EXPLAIN_MAX_DEPTH,
  EXPLAIN_MAX_NODES,
  ExplainPlanSchema,
  GRANTS_MAX,
  KILL_QUERY_PREVIEW_MAX,
  LOCKS_MAX,
  PRINCIPALS_MAX,
  PROCESS_QUERY_MAX_BYTES,
  PROCESSES_MAX,
  SecurityOperationSchema,
  type ExplainNode,
  type PrivilegeGrant,
} from '../index';

// WP 4.1, review of #130: what the admin namespaces cap and refuse, so a frozen shape can't be loosened later.

const node = (id: string, children: ExplainNode[] = []): ExplainNode => ({
  id,
  type: 'Result',
  relation: null,
  detail: null,
  estimatedRows: 1,
  actualRows: null,
  loops: null,
  startupCost: null,
  totalCost: null,
  actualTimeMs: null,
  buffers: null,
  spilled: null,
  fullScan: null,
  extra: {},
  children,
});

const plan = (root: ExplainNode) => ({
  engine: 'postgres',
  analyzed: false,
  root,
  planningMs: null,
  executionMs: null,
  raw: { format: 'json', text: '[]' },
  highlights: [],
  truncated: false,
});

const grant: PrivilegeGrant = {
  principal: { name: 'app', host: '%' },
  privilege: 'SELECT',
  grantable: false,
  grantor: null,
  object: { kind: 'database', name: 'shop', pattern: null },
};

const process = {
  id: '4101',
  user: 'app',
  database: 'shop',
  clientAddress: null,
  applicationName: null,
  state: 'active',
  query: 'SELECT 1',
  queryTruncated: false,
  backendStartedAt: null,
  queryStartedAt: null,
  durationMs: null,
  wait: null,
  blockedBy: [],
  background: false,
  own: false,
};

describe('admin namespace bounds (WP 4.1, review of #130)', () => {
  it('caps every server list and says when it cut one', () => {
    const list = CORE_METHODS['activity.list'].result;
    expect(list.parse({ items: [process], truncated: false })).toEqual({
      items: [process],
      truncated: false,
    });
    expect(list.safeParse([process]).success).toBe(false);
    const many = (count: number) => Array.from({ length: count }, (_, i) => ({ ...process, id: String(i) }));
    expect(list.safeParse({ items: many(PROCESSES_MAX + 1), truncated: true }).success).toBe(false);
    const long = { ...process, query: 'é'.repeat(PROCESS_QUERY_MAX_BYTES / 2 + 1) };
    expect(list.safeParse({ items: [long], truncated: false }).success).toBe(false);
    expect(CORE_METHODS['activity.locks'].result.safeParse({ items: [], truncated: false }).success).toBe(
      true,
    );
    expect(CORE_METHODS['users.list'].result.safeParse({ items: [], truncated: false }).success).toBe(true);
    expect(
      CORE_METHODS['users.privileges'].result.safeParse({ items: [grant], truncated: true }).success,
    ).toBe(true);
    expect(Math.min(PROCESSES_MAX, LOCKS_MAX, PRINCIPALS_MAX, GRANTS_MAX)).toBeGreaterThan(0);
  });

  it('bounds a plan’s depth without recursing past it', () => {
    const chain = (depth: number): ExplainNode => {
      let root = node('n0');
      for (let i = 1; i < depth; i++) root = node(`n${i}`, [root]);
      return root;
    };
    expect(ExplainPlanSchema.safeParse(plan(chain(EXPLAIN_MAX_DEPTH))).success).toBe(true);
    expect(ExplainPlanSchema.safeParse(plan(chain(EXPLAIN_MAX_DEPTH + 1))).success).toBe(false);
    // Deeper than any stack: refused at EXPLAIN_MAX_DEPTH, not a RangeError.
    expect(ExplainPlanSchema.safeParse(plan(chain(EXPLAIN_MAX_NODES))).success).toBe(false);
    expect(ExplainPlanSchema.safeParse(plan(node('x'.repeat(65)))).success).toBe(false);
  });

  it('caps a diff’s items, its DDL and its ids', () => {
    const item = {
      id: 'i1',
      kind: 'table',
      change: 'added',
      name: 't',
      parentId: null,
      sourceDdl: 'CREATE TABLE t (id int)',
      targetDdl: null,
      destructive: false,
    };
    const diff = (items: object[], diffId = '0b9d6c2e-3f0a-4d1e-9a51-8c6f2e1d7a40') => ({
      diffId,
      engine: 'postgres',
      items,
      comparedAt: 'x',
    });
    const compared = CORE_METHODS['diff.compare'].result;
    expect(compared.safeParse(diff([item])).success).toBe(true);
    expect(DIFF_ITEMS_MAX).toBe(DIFF_SELECTION_MAX);
    const many = Array.from({ length: DIFF_ITEMS_MAX + 1 }, (_, i) => ({ ...item, id: `i${i}` }));
    expect(compared.safeParse(diff(many)).success).toBe(false);
    expect(
      compared.safeParse(diff([{ ...item, sourceDdl: 'x'.repeat(DIFF_DDL_MAX_BYTES + 1) }])).success,
    ).toBe(false);
    const full = 'x'.repeat(DIFF_DDL_MAX_BYTES);
    const total = Array.from({ length: DIFF_DDL_TOTAL_MAX_BYTES / DIFF_DDL_MAX_BYTES / 2 + 1 }, (_, i) => ({
      ...item,
      id: `i${i}`,
      sourceDdl: full,
      targetDdl: full,
    }));
    expect(compared.safeParse(diff(total)).success).toBe(false);
    expect(compared.safeParse(diff([item], 'd'.repeat(65))).success).toBe(false);
    const scripted = { text: '', statements: [], warnings: [], destructiveItemIds: [] };
    expect(CORE_METHODS['diff.script'].result.safeParse(scripted).success).toBe(false);
    expect(CORE_METHODS['diff.script'].result.safeParse({ ...scripted, transactional: true }).success).toBe(
      true,
    );
  });

  it('accepts only what a dialect can quote: privilege keywords, dotted parameters, grant patterns', () => {
    const op = (patch: Partial<PrivilegeGrant>) => ({ kind: 'grant', grants: [{ ...grant, ...patch }] });
    for (const privilege of ['SELECT', 'ALL PRIVILEGES', 'CREATE TEMPORARY TABLES', 'SHOW_ROUTINE'])
      expect(SecurityOperationSchema.safeParse(op({ privilege })).success, privilege).toBe(true);
    for (const privilege of ['select', 'SELECT; DROP TABLE t', 'ALL  PRIVILEGES', "SELECT'", ''])
      expect(SecurityOperationSchema.safeParse(op({ privilege })).success, privilege).toBe(false);
    const pattern = (value: string) => op({ object: { kind: 'database', name: null, pattern: value } });
    for (const value of ['*', '*.*', 'shop.*', 'shop\\_%', 'shop.orders', 'odd name`'])
      expect(SecurityOperationSchema.safeParse(pattern(value)).success, value).toBe(true);
    for (const value of ['a.b.c', '', '.x', 'x.', 'a\u0000b'])
      expect(SecurityOperationSchema.safeParse(pattern(value)).success, value).toBe(false);
    const config = (parameter: string) => ({ kind: 'setConfig', name: 'app', parameter, value: 'x' });
    expect(SecurityOperationSchema.safeParse(config('pg_stat_statements.track')).success).toBe(true);
    for (const parameter of ['search_path = 1', '1abc', 'a-b', "work_mem'"])
      expect(SecurityOperationSchema.safeParse(config(parameter)).success, parameter).toBe(false);
  });

  it('sets a password only at creation or with setPassword, and tells accounts apart by host', () => {
    const alter = SecurityOperationSchema.parse({
      kind: 'alterPrincipal',
      name: 'app',
      patch: { canLogin: true, password: 'sneaky' },
    });
    expect(JSON.stringify(alter)).not.toContain('sneaky');
    const privileges = CORE_METHODS['users.privileges'].params;
    const parsed = privileges.parse({ connectionId: 'c1', principal: { name: 'bob', host: 'localhost' } });
    expect(parsed.principal).toEqual({ name: 'bob', host: 'localhost' });
    expect(privileges.safeParse({ connectionId: 'c1', principal: 'bob' }).success).toBe(false);
    const preview = CORE_METHODS['users.preview'].result;
    expect(preview.safeParse({ statements: [], warnings: [], transactional: false }).success).toBe(true);
    expect(preview.safeParse({ statements: [], warnings: [] }).success).toBe(false);
  });

  it('names the session a kill ends in its confirmation', () => {
    const confirmation = {
      status: 'needsConfirmation',
      token: 't',
      level: 'confirmWrites',
      environment: 'production',
      connectionName: 'prod',
      statements: [],
      requireTypedName: false,
      process: { id: '4101', user: 'app', database: 'shop', query: 'UPDATE orders …', queryTruncated: true },
    };
    expect(ConfirmationRequiredSchema.parse(confirmation)).toEqual(confirmation);
    const query = 'x'.repeat(KILL_QUERY_PREVIEW_MAX + 1);
    expect(
      ConfirmationRequiredSchema.safeParse({ ...confirmation, process: { ...confirmation.process, query } })
        .success,
    ).toBe(false);
  });
});

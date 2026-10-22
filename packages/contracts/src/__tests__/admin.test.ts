import { describe, expect, it } from 'vitest';

import {
  CORE_METHODS,
  DIFF_OBJECT_KINDS,
  DRIVER_FEATURES,
  DriverCapabilitiesSchema,
  EXPLAIN_EXPORT_MAX_BYTES,
  EXPLAIN_MAX_NODES,
  EXPLAIN_RAW_MAX_BYTES,
  EXPLAIN_SQL_MAX_BYTES,
  LIMITED_BY_MAX_LENGTH,
  ExplainPlanSchema,
  SafetyOriginSchema,
  SafetyReasonSchema,
  SECURITY_OPERATIONS_MAX,
  SecurityOperationSchema,
  type DriverCapabilities,
  type ExplainNode,
  type ExplainPlan,
  type PrivilegeGrant,
  type SecurityOperation,
} from '../index';

// WP 4.1 for WPs 5.9–5.12: the explain, activity, users and diff namespaces, and the driver features the UI reads.

const node = (id: string, children: ExplainNode[] = []): ExplainNode => ({
  id,
  type: 'Seq Scan',
  relation: { connectionId: '', database: null, schema: 'public', name: 'orders', kind: 'table' },
  detail: null,
  estimatedRows: 100,
  actualRows: null,
  loops: null,
  startupCost: 0,
  totalCost: 12.5,
  actualTimeMs: null,
  buffers: null,
  spilled: null,
  fullScan: true,
  extra: { Filter: '(id > 1)', parallel: false, workers: 2, note: null },
  children,
});

const plan = (root: ExplainNode): ExplainPlan => ({
  engine: 'postgres',
  analyzed: false,
  root,
  planningMs: null,
  executionMs: null,
  raw: { format: 'json', text: '[]' },
  highlights: [{ nodeId: 'n3', kind: 'seqScanLarge', ratio: null }],
  truncated: false,
});

const grant: PrivilegeGrant = {
  principal: { name: 'app', host: '%' },
  privilege: 'SELECT',
  grantable: false,
  grantor: null,
  object: {
    kind: 'object',
    ref: { connectionId: '', database: 'shop', schema: null, name: 'orders', kind: 'table' },
  },
};

const OPERATIONS: SecurityOperation[] = [
  {
    kind: 'createPrincipal',
    principal: { name: 'app', host: '%', kind: 'user', canLogin: true, attributes: {}, password: 's3cret' },
  },
  { kind: 'alterPrincipal', name: 'app', host: '%', patch: { canLogin: false } },
  { kind: 'dropPrincipal', name: 'old', reassignTo: 'postgres', dropOwned: true },
  { kind: 'grant', grants: [grant] },
  {
    kind: 'revoke',
    grants: [{ ...grant, object: { kind: 'schema', name: 'public', pattern: null } }],
  },
  {
    kind: 'grantRole',
    role: { name: 'readers' },
    member: { name: 'app', host: 'localhost' },
    admin: false,
    inherit: true,
    set: true,
  },
  { kind: 'revokeRole', role: { name: 'readers' }, member: { name: 'app' } },
  { kind: 'setPassword', name: 'app', password: 'n3w' },
  { kind: 'setConfig', name: 'app', parameter: 'search_path', value: null },
];

describe('admin namespaces (WP 4.1)', () => {
  it('gives each method to the WP that builds it', () => {
    const impl = (prefix: string) =>
      Object.entries(CORE_METHODS)
        .filter(([name]) => name.startsWith(prefix))
        .map(([name, spec]) => `${name} ${spec.impl}`);
    expect(impl('explain.')).toEqual(['explain.plan 5.9', 'explain.export 5.9', 'explain.running 5.10']);
    expect(impl('activity.').every((entry) => entry.endsWith(' 5.10'))).toBe(true);
    expect(impl('users.').every((entry) => entry.endsWith(' 5.11'))).toBe(true);
    expect(impl('diff.').every((entry) => entry.endsWith(' 5.12'))).toBe(true);
  });

  it('accepts a three-level plan and bounds its size', () => {
    const tree = node('n1', [node('n2', [node('n3')]), node('n4')]);
    expect(ExplainPlanSchema.parse(plan(tree))).toEqual(plan(tree));
    const wide = node(
      'root',
      Array.from({ length: EXPLAIN_MAX_NODES }, (_, i) => node(`c${i}`)),
    );
    expect(ExplainPlanSchema.safeParse(plan(wide)).success).toBe(false);
    const raw = { format: 'text', text: 'é'.repeat(EXPLAIN_RAW_MAX_BYTES / 2 + 1) } as const;
    expect(ExplainPlanSchema.safeParse({ ...plan(node('n1')), raw }).success).toBe(false);
    expect(
      ExplainPlanSchema.safeParse({ ...plan(node('n1')), highlights: [{ nodeId: 'n1', kind: 'slow' }] })
        .success,
    ).toBe(false);
  });

  it('plans without ANALYZE unless the caller asks, and never defaults it (query lens C8b)', () => {
    const params = CORE_METHODS['explain.plan'].params;
    const base = { connectionId: 'c1', sessionKey: 'tab:t1', sql: 'DELETE FROM orders' };
    const parsed = params.parse(base);
    expect(parsed).toEqual(base);
    expect('analyze' in parsed).toBe(false);
    expect(params.parse({ ...base, analyze: true, confirmationToken: 't' })).toMatchObject({ analyze: true });
    expect(params.safeParse({ ...base, sql: '' }).success).toBe(false);
    expect(params.safeParse({ ...base, sql: 'é'.repeat(EXPLAIN_SQL_MAX_BYTES / 2 + 1) }).success).toBe(false);
    const result = CORE_METHODS['explain.plan'].result;
    expect(result.safeParse({ status: 'done', plan: plan(node('n1')) }).success).toBe(true);
  });

  it('exports a plan only to an absolute path whose extension names its format (WP 5.9)', () => {
    const exported = CORE_METHODS['explain.export'];
    const json = { path: '/Users/me/plan.json', format: 'json', data: '{"engine":"postgres"}' };
    expect(exported.params.parse(json)).toEqual(json);
    expect(exported.params.safeParse({ ...json, path: 'C:\\Users\\me\\Plan.JSON' }).success).toBe(true);
    const png = { path: '/Users/me/plan.png', format: 'png', data: 'iVBORw0KGgo=' };
    expect(exported.params.safeParse(png).success).toBe(true);
    expect(exported.params.safeParse({ path: '/tmp/plan.svg', format: 'svg', data: '<svg/>' }).success).toBe(
      true,
    );
    const cases: [string, object][] = [
      ['another format', { format: 'pdf', path: '/Users/me/plan.pdf' }],
      ['a relative path', { path: 'plan.json' }],
      ['another extension', { path: '/Users/me/plan.svg' }],
      ['no extension', { path: '/Users/me/plan' }],
      ['the extension only in a folder name', { path: '/Users/me/plan.json/x' }],
      ['a PNG that is not base64', { ...png, data: 'not base64!' }],
      ['too much data', { data: 'é'.repeat(EXPLAIN_EXPORT_MAX_BYTES / 2 + 1) }],
    ];
    for (const [what, patch] of cases)
      expect(exported.params.safeParse({ ...json, ...patch }).success, what).toBe(false);
    expect(exported.result.parse(null)).toBeNull();
  });

  it('accepts every security operation kind, at most SECURITY_OPERATIONS_MAX at a time', () => {
    expect(new Set(OPERATIONS.map((op) => op.kind)).size).toBe(9);
    for (const op of OPERATIONS) expect(SecurityOperationSchema.parse(op), op.kind).toEqual(op);
    expect(SecurityOperationSchema.safeParse({ kind: 'dropEverything' }).success).toBe(false);
    const preview = CORE_METHODS['users.preview'].params;
    const many = (count: number) => Array.from({ length: count }, () => OPERATIONS[7]);
    expect(preview.safeParse({ connectionId: 'c1', operations: many(SECURITY_OPERATIONS_MAX) }).success).toBe(
      true,
    );
    expect(
      preview.safeParse({ connectionId: 'c1', operations: many(SECURITY_OPERATIONS_MAX + 1) }).success,
    ).toBe(false);
    expect(preview.safeParse({ connectionId: 'c1', operations: [] }).success).toBe(false);
  });

  it('kills a query or a connection, never anything else', () => {
    const kill = CORE_METHODS['activity.kill'].params;
    expect(kill.safeParse({ connectionId: 'c1', processId: '4242', mode: 'query' }).success).toBe(true);
    expect(kill.safeParse({ connectionId: 'c1', processId: '4242', mode: 'server' }).success).toBe(false);
    expect(kill.safeParse({ connectionId: 'c1', processId: '', mode: 'query' }).success).toBe(false);
    expect(CORE_METHODS['activity.kill'].result.safeParse({ status: 'done' }).success).toBe(true);
  });

  it('says which privilege limits the session list, or that none does (WP 5.10 K1)', () => {
    const status = CORE_METHODS['activity.status'].result;
    const base = {
      version: '8.4.3',
      uptimeSeconds: 60,
      connections: { current: 3, max: 151 },
      replica: null,
      ssl: true,
      features: [],
    };
    expect(status.parse({ ...base, limitedBy: 'PROCESS' })).toMatchObject({ limitedBy: 'PROCESS' });
    expect(status.parse({ ...base, limitedBy: null }).limitedBy).toBeNull();
    expect(status.parse(base)).not.toHaveProperty('limitedBy');
    expect(status.safeParse({ ...base, limitedBy: 5 }).success).toBe(false);
  });

  it('bounds limitedBy to a privilege name, not a message (review of #198)', () => {
    const status = CORE_METHODS['activity.status'].result;
    const base = {
      version: '18.0',
      uptimeSeconds: 60,
      connections: { current: 3, max: 100 },
      replica: null,
      ssl: true,
      features: [],
    };
    expect(status.safeParse({ ...base, limitedBy: 'x'.repeat(LIMITED_BY_MAX_LENGTH) }).success).toBe(true);
    expect(status.safeParse({ ...base, limitedBy: 'x'.repeat(LIMITED_BY_MAX_LENGTH + 1) }).success).toBe(
      false,
    );
    expect(LIMITED_BY_MAX_LENGTH).toBe(64);
  });

  it('compares two schema scopes with every option spelled out', () => {
    const compare = CORE_METHODS['diff.compare'].params;
    const scope = { connectionId: 'c1', database: 'shop', schema: 'public' };
    const options = {
      ignoreWhitespace: true,
      ignoreColumnOrder: false,
      ignoreComments: false,
      ignoreOwner: true,
      ignoreGrants: true,
      ignoreTablespace: true,
      kinds: [...DIFF_OBJECT_KINDS],
      renames: [
        { kind: 'column', table: 'customers', source: 'name', target: 'full_name' },
        { kind: 'table', table: null, source: 'clients', target: 'customers' },
      ],
    };
    expect(compare.parse({ source: scope, target: { ...scope, connectionId: 'c2' }, options })).toMatchObject(
      {
        options,
      },
    );
    expect(
      compare.safeParse({ source: scope, target: scope, options: { ...options, kinds: ['cluster'] } })
        .success,
    ).toBe(false);
    const script = CORE_METHODS['diff.script'].params;
    expect(script.safeParse({ diffId: 'd1', selection: ['i1'], format: 'laravel' }).success).toBe(true);
    expect(script.safeParse({ diffId: 'd1', selection: ['i1'], format: 'rails' }).success).toBe(false);
  });

  it('runs kills and user changes under their own safety origin', () => {
    expect(SafetyOriginSchema.parse('admin')).toBe('admin');
  });

  it('marks statements that lose data, and lists what a compare left out (WP 5.12 K3, K4)', () => {
    expect(SafetyReasonSchema.parse('dataLoss')).toBe('dataLoss');
    const diff = { diffId: 'd1', engine: 'mariadb', items: [], comparedAt: 'x' };
    const compared = CORE_METHODS['diff.compare'].result;
    expect(compared.parse(diff)).toEqual(diff);
    const warned = { ...diff, warnings: ['Domains and composite types are not compared.'] };
    expect(compared.parse(warned)).toEqual(warned);
  });

  it('declares driver features, and a v1 driver declares none', () => {
    const v1: DriverCapabilities = {
      schemas: true,
      multipleDatabases: true,
      databaseSwitchInSession: false,
      transactionalDdl: true,
      returning: 'full',
      cancel: true,
      explain: true,
      columnReorder: false,
      objectKinds: ['table'],
      backup: null,
      identifierMaxLength: 63,
    };
    expect(DriverCapabilitiesSchema.parse(v1)).toEqual(v1);
    expect(DriverCapabilitiesSchema.parse({ ...v1, features: [...DRIVER_FEATURES] }).features).toHaveLength(
      10,
    );
    expect(DriverCapabilitiesSchema.safeParse({ ...v1, features: ['telepathy'] }).success).toBe(false);
  });
});

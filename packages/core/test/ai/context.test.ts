import type { AiContextPreview } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { buildContext, type ContextInput } from '#core/ai/context/build';
import { cutPlan, sendablePlan } from '#core/ai/context/plan';
import { groupTables } from '#core/ai/context/schema';
import { column, node, plan, request, sealedAsHarness, table, useContextCore } from './context-fixtures';

// The context builder (WP 5.16 PR 3, plan §3.3.2, AI-4, AI-7): what each part carries and what it never carries, and
// how a context is cut to fit ai.maxContextTokens: rows first, then tables by name only, tables that share a word with
// the prompt, tables the SQL names, then the plan, deepest steps first. Only the SQL and the error that don't fit
// make a context too large.

const f = useContextCore();

const part = (preview: AiContextPreview, kind: string) => preview.parts.find((p) => p.kind === kind);
const context = (overrides: Parameters<typeof request>[0]) =>
  f.app.ai.context({ request: request(overrides) });

describe('the schema part', () => {
  it('carries comments and enum values, and no routine body, view definition, default, check or trigger', async () => {
    f.tables = [
      table(
        'orders',
        [
          column('id', { default: "nextval('orders_id_seq')", dataType: 'integer', nullable: false }),
          column('status', { enumValues: ['open', 'paid'], comment: 'Where the order is' }),
          column('customer_id', { comment: null }),
        ],
        {
          comment: 'One row per order',
          primaryKey: ['id'],
          foreignKeys: [
            {
              name: 'orders_customer_fk',
              columns: ['customer_id'],
              referencedSchema: 'public',
              referencedTable: 'customers',
              referencedColumns: ['id'],
              onUpdate: 'noAction',
              onDelete: 'cascade',
            },
          ],
          checks: [{ name: 'positive', expression: 'CHECK_BODY_total > 0' }],
          triggers: [
            { name: 't', timing: 'before', events: ['insert'], definition: 'TRIGGER_BODY', enabled: true },
          ],
          indexes: [
            {
              name: 'INDEX_NAME',
              columns: [{ name: 'status', expression: null, order: null }],
              unique: false,
              primary: false,
              method: null,
              where: 'INDEX_WHERE',
            },
          ],
          definition: 'VIEW_DEFINITION',
          info: { owner: 'INFO_OWNER', rows: '123456' },
        },
      ),
    ];
    const id = await f.connection();
    const preview = await context({ connectionId: id, sql: 'SELECT * FROM orders' });
    expect(preview.user).toContain('One row per order');
    expect(preview.user).toContain('Where the order is');
    expect(preview.user).toContain('"enumValues":["open","paid"]');
    expect(preview.user).toContain('"primaryKey":["id"]');
    expect(preview.user).toContain('"references":{"schema":"public","table":"customers","columns":["id"]}');
    for (const never of [
      'nextval',
      'CHECK_BODY',
      'TRIGGER_BODY',
      'INDEX_',
      'VIEW_DEFINITION',
      'INFO_OWNER',
      '123456',
    ])
      expect(preview.user, never).not.toContain(never);
    expect(part(preview, 'schema')).toMatchObject({ count: 1, truncated: false });
  });

  it('puts the SQL’s tables first, then Ask’s related ones, then the rest by name only', () => {
    const tables = [
      table('audit_log'),
      table('line_items', [column('order_id')]),
      table('Customers'),
      table('orders'),
    ];
    const groups = groupTables(tables, new Set(['customers']), 'Which ORDERS had the most items?');
    expect(groups.named.map((t) => t.name)).toEqual(['Customers']);
    // line_items shares "items" by name and "order" by nothing: "orders" isn't "order".
    expect(groups.related.map((t) => t.name)).toEqual(['line_items', 'orders']);
    expect(groups.others).toEqual(['audit_log']);
  });

  it('matches the SQL’s quoted names, schema-qualified ones and keywords used as names', async () => {
    f.tables = [table('Order Items'), table('user'), table('events'), table('other')];
    const id = await f.connection();
    const preview = await context({
      connectionId: id,
      task: 'explainQuery',
      prompt: '',
      sql: 'SELECT * FROM public."Order Items" JOIN "user" u ON true WHERE id IN (SELECT id FROM events)',
    });
    const sent = JSON.parse(between(preview.user, 'Schema of')) as {
      tables: { name: string }[];
      otherTables: string[];
    };
    expect(sent.tables.map((t) => t.name)).toEqual(['Order Items', 'user', 'events']);
    expect(sent.otherTables).toEqual(['other']);
  });

  it('when the cap is near, the tables by name only go first, then related ones, then the SQL’s', async () => {
    const wide = (name: string) =>
      table(
        name,
        Array.from({ length: 40 }, (_, at) => column(`${name}_column_${at}`, { comment: 'x'.repeat(40) })),
      );
    f.tables = [
      wide('orders'),
      wide('order_notes'),
      ...Array.from({ length: 300 }, (_, at) => table(`t${at}_${'n'.repeat(30)}`)),
    ];
    await f.app.settings.set({ key: 'ai.maxContextTokens', value: 4000 });
    const id = await f.connection();
    const preview = await context({
      connectionId: id,
      prompt: 'notes per customer',
      sql: 'SELECT * FROM orders',
    });
    expect(preview.estimatedTokens).toBeLessThanOrEqual(4000);
    expect(preview.blocked).toBeNull();
    const sent = JSON.parse(between(preview.user, 'Schema of')) as {
      tables: { name: string }[];
      otherTables: string[];
    };
    expect(sent.tables.map((t) => t.name)).toEqual(['orders', 'order_notes']);
    expect(sent.otherTables.length).toBeLessThan(300);
    expect(part(preview, 'schema')).toMatchObject({ truncated: true });

    await f.app.settings.set({ key: 'ai.maxContextTokens', value: 1000 });
    const tight = await context({
      connectionId: id,
      prompt: 'notes per customer',
      sql: 'SELECT * FROM orders',
    });
    expect(tight.estimatedTokens).toBeLessThanOrEqual(1000);
    expect(tight.blocked).toBeNull();
    expect(tight.user).not.toContain('order_notes_column');
  });
});

/** The JSON inside the envelope after the source line that starts with `source`. */
function between(user: string, source: string): string {
  const lines = user.split('\n');
  const at = lines.findIndex((line) => line.startsWith(source));
  return lines[at + 2] ?? '';
}

describe('the rows part', () => {
  it('rows of another connection, or a tab without one, are resultMismatch', async () => {
    const id = await f.connection();
    const other = await f.connection({ id: 'conn-2', name: 'Other' });
    f.result('r1', other, ['n'], [[1]]);
    for (const connectionId of [id, null])
      await expect(context({ connectionId, rows: { resultId: 'r1', count: 1 } })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'resultMismatch' },
      });
    await expect(context({ connectionId: id, rows: { resultId: 'gone', count: 1 } })).rejects.toMatchObject({
      data: { reason: 'resultMismatch' },
    });
  });

  it('masks secret-looking columns always, sends binary as its size, cuts cells at 1 KiB, as stored', async () => {
    const id = await f.connection();
    f.result(
      'r1',
      id,
      ['email', 'password_hash', 'api_key', 'avatar', 'bio'],
      [
        [
          'a@example.com',
          'HASH_VALUE_1',
          'KEY_VALUE_1',
          { $t: 'binary', size: 2048, hex: 'deadbeef' },
          'é'.repeat(2000),
        ],
        ['b@example.com', 'HASH_VALUE_2', null, null, 'short'],
        ['c@example.com', 'HASH_VALUE_3', 'KEY_VALUE_3', null, null],
      ],
    );
    const preview = await context({ connectionId: id, rows: { resultId: 'r1', count: 2 } });
    const sent = JSON.parse(between(preview.user, 'Rows of')) as { columns: string[]; rows: unknown[][] };
    expect(sent.columns).toEqual(['email', 'password_hash', 'api_key', 'avatar', 'bio']);
    expect(sent.rows).toHaveLength(2);
    expect(sent.rows[0]!.slice(0, 4)).toEqual([
      'a@example.com',
      '[redacted]',
      '[redacted]',
      { binary: 2048 },
    ]);
    expect(sent.rows[1]![2]).toBe('[redacted]');
    expect(Buffer.byteLength(sent.rows[0]![4] as string)).toBe(1024);
    expect(preview.user).not.toMatch(/HASH_VALUE|KEY_VALUE|deadbeef|c@example/);
    expect(part(preview, 'rows')).toMatchObject({ count: 2, truncated: false });
  });

  it('never sends rows of a protected connection', async () => {
    const id = await f.connection({ environment: 'production' });
    f.result('r1', id, ['n'], [[1]]);
    await expect(context({ connectionId: id, rows: { resultId: 'r1', count: 1 } })).resolves.toMatchObject({
      blocked: 'protectedRows',
      user: '',
      parts: [],
    });
  });
});

describe('the plan part', () => {
  const explain = (root: ReturnType<typeof node>) =>
    ({ task: 'explainPlan', prompt: '', sql: 'SELECT * FROM orders', plan: plan(root) }) as const;

  it('goes without raw and without any relation.connectionId', async () => {
    const id = await f.connection();
    const root = node('1', [node('2', [], 'orders')], 'orders');
    root.relation!.connectionId = id;
    const preview = await context({ connectionId: id, ...explain(root) });
    expect(preview.user).toContain(
      '"relation":{"database":"app","schema":"public","name":"orders","kind":"table"}',
    );
    expect(preview.user).not.toContain('connectionId');
    expect(preview.user).not.toContain(id);
    expect(preview.user).not.toContain('"raw"');
    expect(part(preview, 'plan')).toMatchObject({ count: 2, truncated: false });
    // The plan's tables are named tables.
    expect(between(preview.user, 'Schema of')).toContain('"tables":[{"name":"orders"');
  });

  it('a plan whose relations name another connection is planMismatch', async () => {
    const id = await f.connection();
    const root = node('1', [node('2', [], 'orders')]);
    root.children[0]!.relation!.connectionId = 'conn-2';
    await expect(context({ connectionId: id, ...explain(root) })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'planMismatch' },
    });
  });

  it('a plan too big for the budget left is cut, deepest steps first, and marked truncated, not blocked', async () => {
    const id = await f.connection();
    f.tables = [];
    // A chain: 1 → 2 → … → 40, each step with a long detail; and a highlight on the deepest.
    let root = node('40');
    for (let at = 39; at >= 1; at--) root = node(String(at), [root]);
    const walk = (n: ReturnType<typeof node>): void => {
      n.detail = `Filter: ${'y'.repeat(300)}`;
      n.children.forEach(walk);
    };
    walk(root);
    const big = {
      ...explain(root),
      plan: { ...plan(root), highlights: [{ nodeId: '40', kind: 'manyLoops' as const, ratio: null }] },
    };
    await f.app.settings.set({ key: 'ai.maxContextTokens', value: 2000 });
    const preview = await context({ connectionId: id, ...big });
    expect(preview).toMatchObject({ blocked: null });
    expect(preview.estimatedTokens).toBeLessThanOrEqual(2000);
    const sent = part(preview, 'plan')!;
    expect(sent.truncated).toBe(true);
    expect(sent.count).toBeGreaterThan(1);
    expect(sent.count).toBeLessThan(40);
    expect(preview.user).toContain('"id":"1"');
    expect(preview.user).not.toContain('"id":"40"');
    expect(preview.user).not.toContain('manyLoops');
    expect(preview.user).toContain('The plan was cut to fit');
  });

  it('cutPlan takes the deepest steps first, the last of them first, and never the root', () => {
    const root = node('r', [node('a', [node('a1'), node('a2')]), node('b')]);
    const sent = sendablePlan(plan(root), null);
    const ids = (n: { id: string; children: { id: string; children: never[] }[] }): string[] => [
      n.id,
      ...n.children.flatMap((c) => ids(c as never)),
    ];
    const full = JSON.stringify(sent).length;
    const once = cutPlan(sent, full - 1);
    expect(ids(once.plan.root as never)).toEqual(['r', 'a', 'a1', 'b']);
    expect(once.cut).toBe(true);
    expect(ids(cutPlan(sent, 0).plan.root as never)).toEqual(['r']);
    expect(cutPlan(sent, full)).toEqual({ plan: sent, cut: false });
  });
});

describe('the error part', () => {
  it('an error naming the connection’s user, password or host, or an SSH hop’s, is scrubbed, then secret shapes', async () => {
    const id = await f.connection({
      user: 'svc_billing',
      host: 'db7.billing.internal',
      ssh: {
        hops: [
          {
            alias: null,
            host: 'bastion.corp.example',
            port: 22,
            user: 'jumper',
            auth: 'agent',
            keyFile: null,
          },
          { alias: 'inner-hop', host: null, port: null, user: 'hopper2', auth: 'agent', keyFile: null },
        ],
      },
    });
    f.core.services.store.secrets.set(id, 'dbPassword', {
      ciphertext: sealedAsHarness('Pa55w0rd!xyz'),
      backend: 'keychain',
    });
    const message =
      'FATAL: password Pa55w0rd!xyz for svc_billing@db7.billing.internal via jumper@bastion.corp.example, inner-hop as hopper2; Bearer abcdefghijklmnop1234';
    const preview = await context({
      connectionId: id,
      task: 'fixError',
      prompt: '',
      sql: 'SELECT 1',
      error: { message, hint: 'Ask svc_billing for token=s3cr3tvalue', engineCode: '28P01', position: 3 },
    });
    for (const secret of [
      'Pa55w0rd',
      'svc_billing',
      'db7.billing',
      'jumper',
      'bastion.corp',
      'inner-hop',
      'hopper2',
      'abcdefghijklmnop1234',
      's3cr3tvalue',
    ])
      expect(preview.user, secret).not.toContain(secret);
    expect(preview.user).toContain('[redacted]');
    expect(preview.user).toContain('"engineCode":"28P01","position":3');
  });

  it('cuts the message and the hint to 2 KiB between them', async () => {
    const preview = await context({
      connectionId: null,
      task: 'fixError',
      prompt: '',
      sql: 'SELECT 1',
      error: { message: 'm'.repeat(3000), hint: 'h'.repeat(100), engineCode: null, position: null },
    });
    const sent = JSON.parse(between(preview.user, 'The error')) as { message: string; hint: string };
    expect(sent.message).toHaveLength(2048);
    expect(sent.hint).toBe('');
    expect(part(preview, 'error')).toMatchObject({ truncated: true });
  });
});

describe('what each task sends', () => {
  // Review of #477, item 3: an error goes only with Fix error, a plan only with Why is this slow?
  it('drops an error unless the task is fixError, and a plan unless it is explainPlan', async () => {
    const id = await f.connection();
    f.tables = [table('orders'), table('plan_only')];
    const error = { message: 'ERROR_TEXT_HERE', hint: null, engineCode: null, position: null };
    const root = node('1', [], 'plan_only');
    root.detail = 'PLAN_DETAIL_HERE';
    for (const task of ['generate', 'explainQuery', 'fixError', 'explainPlan'] as const) {
      const preview = await context({
        connectionId: id,
        task,
        prompt: task === 'generate' ? 'Count the orders' : '',
        sql: 'SELECT * FROM orders',
        error,
        plan: plan(root),
      });
      const kinds = preview.parts.map((p) => p.kind);
      expect(kinds.includes('error'), task).toBe(task === 'fixError');
      expect(kinds.includes('plan'), task).toBe(task === 'explainPlan');
      expect(preview.user.includes('ERROR_TEXT_HERE'), task).toBe(task === 'fixError');
      expect(preview.user.includes('PLAN_DETAIL_HERE'), task).toBe(task === 'explainPlan');
      // A dropped plan's tables aren't named tables either.
      const sent = JSON.parse(between(preview.user, 'Schema of')) as { tables: { name: string }[] };
      expect(
        sent.tables.some((t) => t.name === 'plan_only'),
        task,
      ).toBe(task === 'explainPlan');
    }
  });

  it('a dropped plan from another connection is no reason to refuse', async () => {
    const id = await f.connection();
    const root = node('1', [], 'orders');
    root.relation!.connectionId = 'conn-other';
    await expect(
      context({ connectionId: id, task: 'explainQuery', prompt: '', sql: 'SELECT 1', plan: plan(root) }),
    ).resolves.toMatchObject({ blocked: null });
  });
});

describe('the cap', () => {
  it('only the SQL and the error that don’t fit make a context tooLarge, with nothing else in it', async () => {
    const id = await f.connection();
    f.result('r1', id, ['n'], [[1]]);
    await f.app.settings.set({ key: 'ai.maxContextTokens', value: 1000 });
    const preview = await context({
      connectionId: id,
      sql: `SELECT '${'z'.repeat(4000)}'`,
      rows: { resultId: 'r1', count: 1 },
    });
    expect(preview.blocked).toBe('tooLarge');
    expect(preview.parts.map((p) => p.kind)).toEqual(['instructions', 'prompt', 'sql']);
    // Nothing is kept for complete.
    expect(preview.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('a fitting context reports each part with its size', async () => {
    const id = await f.connection();
    const preview = await context({ connectionId: id, sql: 'SELECT 1' });
    const bytes = (text: string) => Buffer.byteLength(text);
    expect(part(preview, 'instructions')!.bytes).toBe(bytes(preview.system));
    expect(part(preview, 'prompt')!.bytes).toBe(bytes('Count the orders'));
    expect(preview.estimatedTokens).toBe(
      Math.ceil(bytes(preview.system) / 3) + Math.ceil(bytes(preview.user) / 3),
    );
  });

  it('buildContext alone: rows go before any table', () => {
    const input: ContextInput = {
      task: 'generate',
      prompt: 'p',
      engine: 'PostgreSQL',
      dialect: 'postgres',
      sql: null,
      error: null,
      plan: null,
      schema: { database: null, schema: null, groups: { named: [], related: [], others: ['a', 'b'] } },
      rows: { columns: ['n'], rows: Array.from({ length: 20 }, () => ['v'.repeat(500)]) },
      maxTokens: 3000,
      nonce: 'n0',
    };
    const built = buildContext(input);
    expect(built.tooLarge).toBe(false);
    expect(built.estimatedTokens).toBeLessThanOrEqual(3000);
    expect(built.parts.find((p) => p.kind === 'rows')).toMatchObject({ truncated: true });
    expect(built.parts.find((p) => p.kind === 'schema')).toMatchObject({ count: 2, truncated: false });
  });
});

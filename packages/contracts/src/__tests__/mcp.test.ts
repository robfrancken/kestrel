import { describe, expect, it } from 'vitest';

import {
  CORE_EVENTS,
  CORE_METHODS,
  MCP_BRIDGE_CLIENT_LINE_MAX,
  MCP_BRIDGE_EVENTS,
  MCP_BRIDGE_METHODS,
  MCP_BRIDGE_SERVER_LINE_MAX,
  MCP_CALLS_PER_CLIENT_MAX,
  MCP_CELL_MAX,
  MCP_LAUNCHER_ENV_MAX,
  MCP_PROTECTED_CALLS_MAX,
  MCP_REASONS,
  MCP_ROWS_MAX_BYTES,
  MCP_SCREENSHOT_MAX_BYTES,
  MCP_SQL_MAX,
  MCP_TOOLS,
  McpAccessSchema,
  McpActivitySchema,
  McpCellSchema,
  McpConnectionSchema,
  MCP_TEXT_MAX,
  McpFindingSchema,
  McpFindingSummarySchema,
  McpLauncherSchema,
  McpRowsSchema,
  McpStatusSchema,
  McpTableSchema,
  NAMESPACE_OWNERS,
  SafetyOriginSchema,
} from '../index';

// WP 5.18 (2.39.0, 02 §5.ap): the suite MCP server's window methods and the bridge's own catalog.

const nonce = 'A'.repeat(43);
const status = {
  enabled: false,
  listening: false,
  clients: [],
  sources: { findings: false, requests: false, deploys: false },
  launcher: null,
};

describe('the mcp origin', () => {
  it('is a safety origin', () => {
    expect(SafetyOriginSchema.options).toContain('mcp');
  });
});

describe('mcp.* (window methods)', () => {
  it('is a shared namespace owned by WP 5.18', () => {
    expect(NAMESPACE_OWNERS['mcp']).toBe('shared');
    const names = Object.keys(CORE_METHODS).filter((name) => name.startsWith('mcp.'));
    expect(names.sort()).toEqual([
      'mcp.access.list',
      'mcp.access.set',
      'mcp.activity.list',
      'mcp.rotateToken',
      'mcp.setEnabled',
      'mcp.snippets',
      'mcp.sources.set',
      'mcp.status',
    ]);
    for (const name of names) expect(CORE_METHODS[name as keyof typeof CORE_METHODS].impl, name).toBe('5.18');
    expect(CORE_EVENTS['mcp.changed'].routing).toBe('broadcast');
    expect(CORE_EVENTS['mcp.activity'].routing).toBe('broadcast');
  });

  it('takes writes only with read', () => {
    const set = CORE_METHODS['mcp.access.set'].params;
    expect(set.safeParse({ connectionId: 'c1', read: true, writes: true }).success).toBe(true);
    expect(set.safeParse({ connectionId: 'c1', read: false, writes: true }).success).toBe(false);
    expect(
      set.safeParse({ connectionId: 'c1', read: true, writes: false, confirmName: 'prod' }).success,
    ).toBe(true);
    expect(
      set.safeParse({ connectionId: 'c1', read: true, writes: false, confirmName: 'x'.repeat(257) }).success,
    ).toBe(false);
    expect(set.safeParse({ connectionId: 'c1', read: true, writes: false, extra: 1 }).success).toBe(false);
  });

  it('says when a connection needs confirming again, and never has writes without read', () => {
    const access = {
      connectionId: 'c1',
      read: true,
      writes: false,
      needsConfirm: true,
      updatedAt: '2026-10-29T10:00:00Z',
    };
    expect(McpAccessSchema.safeParse(access).success).toBe(true);
    expect(McpAccessSchema.safeParse({ ...access, read: false, writes: true }).success).toBe(false);
    expect(McpAccessSchema.safeParse({ ...access, needsConfirm: undefined }).success).toBe(false);
  });

  it('bounds the status: at most 8 clients, names of at most 64 characters', () => {
    const client = {
      name: 'claude-code',
      version: '2.1.0',
      project: null,
      connectedAt: '2026-10-29T10:00:00Z',
    };
    expect(McpStatusSchema.safeParse({ ...status, clients: [client] }).success).toBe(true);
    expect(McpStatusSchema.safeParse({ ...status, clients: Array(9).fill(client) }).success).toBe(false);
    expect(
      McpStatusSchema.safeParse({ ...status, clients: [{ ...client, name: 'x'.repeat(65) }] }).success,
    ).toBe(false);
  });

  it('records activity with a tool, an outcome and a reason, never SQL', () => {
    const activity = {
      id: 'a1',
      at: '2026-10-29T10:00:00Z',
      agent: 'claude-code',
      projectId: null,
      tool: 'run_query',
      target: 'shop-dev',
      status: 'refused',
      reason: 'readsOnly',
      ms: 3,
    };
    expect(McpActivitySchema.safeParse(activity).success).toBe(true);
    expect(McpActivitySchema.safeParse({ ...activity, reason: 'TIMEOUT' }).success).toBe(true);
    expect(McpActivitySchema.safeParse({ ...activity, tool: 'run_code' }).success).toBe(false);
    expect(McpActivitySchema.safeParse({ ...activity, sql: 'SELECT 1' }).success).toBe(false);
    expect(CORE_METHODS['mcp.activity.list'].params.safeParse({ limit: 501 }).success).toBe(false);
  });

  it('lists the reasons the plan names', () => {
    for (const reason of [
      'oneStatement',
      'readsOnly',
      'functionNotAllowed',
      'notVisible',
      'needsConfirmation',
    ])
      expect(MCP_REASONS).toContain(reason);
    expect(MCP_TOOLS).not.toContain('run_code');
  });
});

describe('#448 (2.42.0)', () => {
  it('tooManyRows is an MCP refusal reason', () => {
    expect(MCP_REASONS).toContain('tooManyRows');
  });
});

describe('the bridge catalog', () => {
  it('shares no name with the core catalog, so no window can call a bridge method', () => {
    for (const name of Object.keys(MCP_BRIDGE_METHODS)) {
      expect(name.startsWith('bridge.'), name).toBe(true);
      expect(name in CORE_METHODS, name).toBe(false);
    }
    for (const name of Object.keys(CORE_METHODS)) expect(name in MCP_BRIDGE_METHODS, name).toBe(false);
    expect(Object.keys(MCP_BRIDGE_EVENTS)).toEqual(['bridge.changed']);
  });

  it('proves the token both ways without sending it: hello and prove take only 43-character base64url values', () => {
    const hello = MCP_BRIDGE_METHODS['bridge.hello'];
    expect(hello.params.safeParse({ nonce }).success).toBe(true);
    expect(hello.params.safeParse({ nonce: 'A'.repeat(42) }).success).toBe(false);
    expect(hello.params.safeParse({ nonce: `${'A'.repeat(42)}=` }).success).toBe(false);
    expect(hello.params.safeParse({ nonce, token: nonce }).success).toBe(false);
    expect(hello.result.safeParse({ nonce, proof: nonce }).success).toBe(true);

    const prove = MCP_BRIDGE_METHODS['bridge.prove'];
    const params = {
      proof: nonce,
      client: { name: 'claude-code', version: '2.1.0' },
      root: '/Users/dev/shop',
    };
    expect(prove.params.safeParse(params).success).toBe(true);
    expect(prove.params.safeParse({ ...params, root: null }).success).toBe(true);
    expect(prove.params.safeParse({ ...params, root: 'shop' }).success).toBe(false);
    expect(prove.params.safeParse({ ...params, client: { name: '', version: null } }).success).toBe(false);
    expect(
      prove.params.safeParse({ ...params, client: { name: 'x'.repeat(65), version: null } }).success,
    ).toBe(false);
    expect(prove.result.safeParse({ project: null, tools: ['run_query'] }).success).toBe(true);
    expect(prove.result.safeParse({ project: null, tools: ['run_code'] }).success).toBe(false);
  });

  it('bounds SQL at 100 KiB and rows at 5,000', () => {
    const run = MCP_BRIDGE_METHODS['bridge.runQuery'].params;
    expect(run.safeParse({ connectionId: 'c1', sql: 'SELECT 1' }).success).toBe(true);
    expect(run.safeParse({ connectionId: 'c1', sql: 'x'.repeat(100 * 1024 + 1) }).success).toBe(false);
    expect(run.safeParse({ connectionId: 'c1', sql: '' }).success).toBe(false);
    expect(run.safeParse({ connectionId: 'c1', sql: 'SELECT 1', maxRows: 5001 }).success).toBe(false);
  });

  it('carries cells as JSON values, binary as its size only', () => {
    for (const cell of ['a', 1, true, null, { binary: 16 }])
      expect(McpCellSchema.safeParse(cell).success).toBe(true);
    expect(McpCellSchema.safeParse({ binary: 16, bytes: 'AAAA' }).success).toBe(false);
    expect(McpCellSchema.safeParse([1]).success).toBe(false);
  });

  it('asks findings for what to include, and caps list sizes', () => {
    const get = MCP_BRIDGE_METHODS['bridge.findings.get'].params;
    const findingId = '0192f3a4-7b2c-7d4e-8f90-1a2b3c4d5e6f';
    expect(get.safeParse({ findingId, include: ['requests', 'diff', 'screenshot'] }).success).toBe(true);
    expect(get.safeParse({ findingId, include: ['posts'] }).success).toBe(false);
    expect(MCP_BRIDGE_METHODS['bridge.findings.list'].params.safeParse({ limit: 51 }).success).toBe(false);
    expect(MCP_BRIDGE_METHODS['bridge.requests.list'].params.safeParse({ limit: 51 }).success).toBe(false);
    expect(MCP_BRIDGE_METHODS['bridge.deploys.list'].params.safeParse({ limit: 21 }).success).toBe(false);
  });
});

describe('the review of #421', () => {
  const connection = {
    id: 'c1',
    name: 'shop-dev',
    engine: 'postgres',
    environment: { tag: 'development', key: 'dev', name: 'Dev' },
    project: { id: 'p1', name: 'shop' },
    writes: false,
  };
  const table = {
    database: null,
    schema: 'public',
    name: 'users',
    comment: null,
    columns: [{ name: 'id', type: 'int', nullable: false, default: null, comment: null }],
    primaryKey: ['id'],
    indexes: [],
    foreignKeys: [],
    referencedBy: [],
    checks: [],
  };
  const rows = {
    columns: [{ name: 'id', type: 'int' }],
    rows: [[1]],
    truncated: { rows: false, bytes: false, cells: 0 },
    ms: 1,
  };
  const finding = {
    id: '0192f3a4-7b2c-7d4e-8f90-1a2b3c4d5e6f',
    title: 'Checkout fails',
    pull: { number: 12, title: 'Fix checkout' },
    step: null,
    sha: 'abc1234',
    url: null,
    createdAt: '2026-10-29T10:00:00Z',
    counts: { requests: 1, diffTables: 0 },
    posted: false,
  };

  it('1: bridge.changed goes to one client, each with its own tools', () => {
    expect(MCP_BRIDGE_EVENTS['bridge.changed'].routing).toBe('origin');
  });

  it('2: exports a line cap per direction; a reply holds a 1 MiB screenshot as base64, a request holds 100 KiB of SQL', () => {
    expect(MCP_BRIDGE_CLIENT_LINE_MAX).toBe(1024 * 1024);
    expect(MCP_BRIDGE_SERVER_LINE_MAX).toBe(2 * 1024 * 1024);
    expect(MCP_BRIDGE_SERVER_LINE_MAX).toBeGreaterThan(
      Math.ceil(MCP_SCREENSHOT_MAX_BYTES / 3) * 4 + 64 * 1024,
    );
    expect(MCP_BRIDGE_CLIENT_LINE_MAX).toBeGreaterThan(MCP_SQL_MAX * 6);
  });

  it('5: results are strict, so a field nobody allow-listed fails validation', () => {
    expect(McpConnectionSchema.safeParse(connection).success).toBe(true);
    expect(McpConnectionSchema.safeParse({ ...connection, host: 'db.internal' }).success).toBe(false);
    expect(
      McpConnectionSchema.safeParse({ ...connection, environment: { ...connection.environment, url: 'x' } })
        .success,
    ).toBe(false);
    expect(McpTableSchema.safeParse(table).success).toBe(true);
    expect(McpTableSchema.safeParse({ ...table, ddl: 'CREATE TABLE users ()' }).success).toBe(false);
    expect(McpRowsSchema.safeParse(rows).success).toBe(true);
    expect(McpRowsSchema.safeParse({ ...rows, sql: 'SELECT 1' }).success).toBe(false);
    expect(McpFindingSummarySchema.safeParse(finding).success).toBe(true);
    expect(McpFindingSummarySchema.safeParse({ ...finding, description: 'x' }).success).toBe(false);
    const prove = MCP_BRIDGE_METHODS['bridge.prove'].result;
    expect(prove.safeParse({ project: null, tools: [] }).success).toBe(true);
    expect(prove.safeParse({ project: null, tools: [], token: 'A'.repeat(43) }).success).toBe(false);
  });

  it('5: caps a cell at MCP_CELL_MAX characters and the rows at MCP_ROWS_MAX_BYTES of JSON', () => {
    expect(McpCellSchema.safeParse('x'.repeat(MCP_CELL_MAX)).success).toBe(true);
    expect(McpCellSchema.safeParse('x'.repeat(MCP_CELL_MAX + 1)).success).toBe(false);
    const cell = 'x'.repeat(MCP_CELL_MAX);
    const many = Array.from({ length: Math.ceil(MCP_ROWS_MAX_BYTES / MCP_CELL_MAX) + 1 }, () => [cell]);
    expect(McpRowsSchema.safeParse({ ...rows, rows: many }).success).toBe(false);
    expect(McpRowsSchema.safeParse({ ...rows, rows: many.slice(0, 100) }).success).toBe(true);
  });

  it('5: exports the in-flight caps', () => {
    expect(MCP_CALLS_PER_CLIENT_MAX).toBe(4);
    expect(MCP_PROTECTED_CALLS_MAX).toBe(2);
  });

  it('7: environment keys are Project environment keys', () => {
    expect(
      McpConnectionSchema.safeParse({ ...connection, environment: { ...connection.environment, key: 'a b' } })
        .success,
    ).toBe(false);
    const deploys = MCP_BRIDGE_METHODS['bridge.deploys.list'].params;
    expect(deploys.safeParse({ environmentKey: 'staging' }).success).toBe(true);
    expect(deploys.safeParse({ environmentKey: '../x' }).success).toBe(false);
  });

  it('7: tool lists hold at most every tool', () => {
    const tools = [...MCP_TOOLS, 'run_query'];
    expect(MCP_BRIDGE_METHODS['bridge.prove'].result.safeParse({ project: null, tools }).success).toBe(false);
    expect(MCP_BRIDGE_EVENTS['bridge.changed'].payload.safeParse({ tools }).success).toBe(false);
    expect(MCP_BRIDGE_EVENTS['bridge.changed'].payload.safeParse({ tools: [...MCP_TOOLS] }).success).toBe(
      true,
    );
  });

  it('7: the launcher carries at most MCP_LAUNCHER_ENV_MAX environment variables', () => {
    const launcher = {
      command: '/usr/bin/x',
      args: [],
      env: { ELECTRON_RUN_AS_NODE: '1' },
      temporary: false,
    };
    expect(McpLauncherSchema.safeParse(launcher).success).toBe(true);
    const env = Object.fromEntries(
      Array.from({ length: MCP_LAUNCHER_ENV_MAX + 1 }, (_, i) => [`V${i}`, '1']),
    );
    expect(McpLauncherSchema.safeParse({ ...launcher, env }).success).toBe(false);
  });

  it('7: an agent’s folder is a local absolute path, never a network share', () => {
    const prove = MCP_BRIDGE_METHODS['bridge.prove'].params;
    const params = { proof: nonce, client: { name: 'claude-code', version: null } };
    expect(prove.safeParse({ ...params, root: '/Users/dev/shop' }).success).toBe(true);
    expect(prove.safeParse({ ...params, root: 'C:\\dev\\shop' }).success).toBe(true);
    for (const root of ['//host/share', '\\\\host\\share', '//?/C:/dev'])
      expect(prove.safeParse({ ...params, root }).success, root).toBe(false);
  });
});

describe('the review of #435 (2.41.0)', () => {
  const summary = {
    id: '0192f3a4-7b2c-7d4e-8f90-1a2b3c4d5e6f',
    title: 'Checkout fails',
    pull: { number: 12, title: 'Fix checkout' },
    step: { title: 'Pay' },
    sha: 'abc1234',
    url: 'http://shop.test/checkout',
    createdAt: '2026-10-29T10:00:00Z',
    counts: { requests: 1, diffTables: 0 },
    posted: false,
  };
  const { id, title, pull, step, sha, url, createdAt } = summary;
  const finding = {
    finding: { id, title, pull, step, sha, url, createdAt, description: 'The total is wrong.' },
    requests: null,
    requestsOmitted: 0,
    diff: null,
    screenshot: null,
  };
  const long = 'x'.repeat(MCP_TEXT_MAX + 1);

  it('caps each of a finding’s text fields at MCP_TEXT_MAX characters', () => {
    expect(McpFindingSummarySchema.safeParse(summary).success).toBe(true);
    expect(McpFindingSchema.safeParse(finding).success).toBe(true);
    const edge = 'x'.repeat(MCP_TEXT_MAX);
    expect(McpFindingSummarySchema.safeParse({ ...summary, title: edge }).success).toBe(true);
    for (const patch of [
      { title: long },
      { pull: { number: 12, title: long } },
      { step: { title: long } },
      { sha: long },
      { url: long },
    ]) {
      const name = Object.keys(patch)[0]!;
      expect(McpFindingSummarySchema.safeParse({ ...summary, ...patch }).success, name).toBe(false);
      expect(
        McpFindingSchema.safeParse({ ...finding, finding: { ...finding.finding, ...patch } }).success,
        name,
      ).toBe(false);
    }
    expect(
      McpFindingSchema.safeParse({ ...finding, finding: { ...finding.finding, description: long } }).success,
    ).toBe(false);
  });
});

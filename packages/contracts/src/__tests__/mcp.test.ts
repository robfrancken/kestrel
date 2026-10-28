import { describe, expect, it } from 'vitest';

import {
  CORE_EVENTS,
  CORE_METHODS,
  MCP_BRIDGE_EVENTS,
  MCP_BRIDGE_METHODS,
  MCP_REASONS,
  MCP_TOOLS,
  McpAccessSchema,
  McpActivitySchema,
  McpCellSchema,
  McpStatusSchema,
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

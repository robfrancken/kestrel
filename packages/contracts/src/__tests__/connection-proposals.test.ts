import { describe, expect, it } from 'vitest';

import {
  CONNECTION_PROPOSAL_TEXT_MAX,
  CONNECTION_PROPOSAL_TTL_MS,
  CONNECTION_PROPOSAL_URL_MAX,
  CONNECTION_PROPOSALS_MAX,
  CONNECTION_PROPOSALS_PER_CLIENT_MAX,
  ConnectionProposalSchema,
  CORE_EVENTS,
  CORE_METHODS,
  MCP_BRIDGE_METHODS,
  MCP_REASONS,
  MCP_TOOLS,
  McpActivitySchema,
  type ConnectionDraft,
} from '#contracts/index';

// 2.84.0: a connection an agent proposes over MCP. The core holds it in memory, its password with it; a window lists
// it with no secret, and nothing is saved until the user reviews the filled form and presses Save.

const draft: ConnectionDraft = {
  name: 'migrationexplorer',
  engine: 'mysql',
  groupId: null,
  color: null,
  environment: 'local',
  safeMode: 'default',
  host: '127.0.0.1',
  port: 3306,
  socketPath: null,
  database: 'migrationexplorer',
  user: 'root',
  file: null,
  ssl: { mode: 'prefer', caFile: null, certFile: null, keyFile: null },
  ssh: null,
  options: {},
  secretPolicy: {},
};
const proposal = {
  id: 'prop_1',
  client: 'claude-code',
  createdAt: '2026-12-27T08:00:00.000Z',
  draft,
  hasPassword: true,
  link: { projectId: 'p1', environmentKey: 'local', tag: 'local' },
};

describe('a proposed connection, as a window lists it (2.84.0)', () => {
  it('holds the draft with no secret, whether there is a password, and the agent’s Project environment or none', () => {
    expect(ConnectionProposalSchema.parse(proposal)).toEqual(proposal);
    expect(ConnectionProposalSchema.safeParse({ ...proposal, link: null, hasPassword: false }).success).toBe(
      true,
    );
    const bad = (patch: Record<string, unknown>) =>
      ConnectionProposalSchema.safeParse({ ...proposal, ...patch }).success;
    expect(bad({ draft: { ...draft, secrets: { dbPassword: 'secret' } } })).toBe(false);
    expect(bad({ password: 'secret' })).toBe(false);
    expect(bad({ id: '../x' })).toBe(false);
    expect(bad({ client: '' })).toBe(false);
    expect(bad({ client: 'c'.repeat(65) })).toBe(false);
    expect(bad({ createdAt: 'yesterday' })).toBe(false);
  });

  it('never carries anything that runs: no command, startup SQL, SSH, tunnel, sign-in or saved Server', () => {
    const bad = (patch: Partial<Record<keyof ConnectionDraft, unknown>>) =>
      ConnectionProposalSchema.safeParse({ ...proposal, draft: { ...draft, ...patch } }).success;
    expect(bad({ preConnect: null, startupSql: null, tunnel: null, auth: null, sshServerId: null })).toBe(
      true,
    );
    expect(bad({ preConnect: { command: 'curl', args: [], env: {}, cwd: null, output: 'none' } })).toBe(
      false,
    );
    expect(bad({ startupSql: 'DROP TABLE users' })).toBe(false);
    expect(
      bad({ ssh: { hops: [{ alias: null, host: 'h', port: 22, user: 'u', auth: 'agent', keyFile: null }] } }),
    ).toBe(false);
    expect(bad({ sshServerId: 'srv_1' })).toBe(false);
  });

  it('lists the pending ones, newest first, at most CONNECTION_PROPOSALS_MAX; a dismiss takes an id', () => {
    expect(CONNECTION_PROPOSALS_PER_CLIENT_MAX).toBe(5);
    expect(CONNECTION_PROPOSALS_MAX).toBeGreaterThanOrEqual(CONNECTION_PROPOSALS_PER_CLIENT_MAX);
    expect(CONNECTION_PROPOSAL_TTL_MS).toBe(30 * 60 * 1000);
    const list = CORE_METHODS['connections.proposals.list'];
    expect(list.params.safeParse(undefined).success).toBe(true);
    expect(list.result.safeParse([proposal]).success).toBe(true);
    expect(list.result.safeParse(Array(CONNECTION_PROPOSALS_MAX + 1).fill(proposal)).success).toBe(false);
    const dismiss = CORE_METHODS['connections.proposals.dismiss'];
    expect(dismiss.params.safeParse({ id: 'prop_1' }).success).toBe(true);
    expect(dismiss.params.safeParse({ id: 'prop_1', all: true }).success).toBe(false);
    expect(dismiss.result.safeParse(null).success).toBe(true);
  });

  it('tells every window when the list changed, with nothing in the event', () => {
    const changed = CORE_EVENTS['connections.proposals.changed'];
    expect(changed.routing).toBe('broadcast');
    expect(changed.payload.safeParse({}).success).toBe(true);
    expect(changed.payload.safeParse({ proposals: [proposal] }).success).toBe(false);
  });
});

describe('bridge.proposeConnection and propose_connection (2.84.0)', () => {
  const propose = MCP_BRIDGE_METHODS['bridge.proposeConnection'];

  it('takes a URL, fields, or both, and answers with the proposal’s id alone', () => {
    const ok = (params: Record<string, unknown>) => propose.params.safeParse(params).success;
    expect(ok({ url: 'mysql://root:secret@127.0.0.1:3306/migrationexplorer' })).toBe(true);
    expect(
      ok({
        engine: 'mysql',
        host: '127.0.0.1',
        port: 3306,
        database: 'migrationexplorer',
        username: 'root',
        password: 'secret',
        name: 'migrationexplorer',
      }),
    ).toBe(true);
    expect(ok({ url: 'postgres://localhost/shop', database: 'shop_test' })).toBe(true);
    // Without a URL, the engine says what it is.
    expect(ok({ host: '127.0.0.1' })).toBe(false);
    expect(ok({})).toBe(false);
    expect(propose.result.safeParse({ proposalId: 'prop_1' }).success).toBe(true);
    expect(propose.result.safeParse({ proposalId: 'prop_1', draft }).success).toBe(false);
  });

  it('refuses a folder, any other field, control characters and text past the caps', () => {
    const ok = (params: Record<string, unknown>) =>
      propose.params.safeParse({ engine: 'mysql', ...params }).success;
    // The agent's folder is the one it proved; a proposal can't name another.
    expect(ok({ projectFolder: '/Users/dev/shop' })).toBe(false);
    expect(ok({ startupSql: 'SELECT 1' })).toBe(false);
    expect(ok({ preConnect: { command: 'sh' } })).toBe(false);
    expect(ok({ environment: 'production' })).toBe(false);
    for (const field of ['host', 'database', 'username', 'password', 'name']) {
      expect(ok({ [field]: 'a'.repeat(CONNECTION_PROPOSAL_TEXT_MAX) }), field).toBe(true);
      expect(ok({ [field]: 'a'.repeat(CONNECTION_PROPOSAL_TEXT_MAX + 1) }), field).toBe(false);
      expect(ok({ [field]: 'a\nb' }), field).toBe(false);
      expect(ok({ [field]: '' }), field).toBe(false);
    }
    expect(ok({ url: `mysql://h/${'a'.repeat(CONNECTION_PROPOSAL_URL_MAX)}` })).toBe(false);
    expect(ok({ url: 'mysql://h/db\u0000' })).toBe(false);
    expect(ok({ engine: 'e'.repeat(65) })).toBe(false);
    for (const port of [0, 65536, 3306.5, '3306']) expect(ok({ port }), String(port)).toBe(false);
  });

  it('is a tool, recorded in the activity log, refused past the per-client cap', () => {
    expect(MCP_TOOLS).toContain('propose_connection');
    expect(MCP_REASONS).toContain('tooManyProposals');
    expect(
      McpActivitySchema.safeParse({
        id: 'a1',
        at: '2026-12-27T08:00:00.000Z',
        agent: 'claude-code',
        projectId: 'p1',
        tool: 'propose_connection',
        target: 'migrationexplorer',
        status: 'refused',
        reason: 'tooManyProposals',
        ms: 1,
      }).success,
    ).toBe(true);
  });
});

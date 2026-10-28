import { suiteError, type ConnectionDraft } from '@suite/contracts';
import { describe, expect, it, vi } from 'vitest';

import { connectFailure } from '#core/mcp-bridge/database/errors';
import { runtimeInternals } from '#core/runtime/internals';
import { agent, useBridge, type BridgeFixture } from './harness';

// WP 5.18 PR 3, review focus 5 (plan §3.2.4): a connection that needs the user fails within the MCP call, and no
// window is asked. A password that isn't saved and an unknown host key refuse at once; a connection with a pre-connect
// command is used only while the app has it open; errors while connecting are fixed codes with {brand}'s own text,
// never the driver's host, user or port.

const draft = (patch: Partial<ConnectionDraft> = {}): ConnectionDraft => ({
  name: 'shop-dev',
  engine: 'postgres',
  groupId: null,
  color: null,
  environment: 'development',
  safeMode: 'off',
  host: '127.0.0.1',
  port: 1,
  socketPath: null,
  database: 'shop',
  user: 'agent_user_x',
  file: null,
  ssl: { mode: 'disable', caFile: null, certFile: null, keyFile: null },
  ssh: null,
  options: {},
  secretPolicy: {},
  ...patch,
});

async function optedIn(f: BridgeFixture, patch: Partial<ConnectionDraft> = {}): Promise<string> {
  const { id } = await f.app.connections.save({ draft: draft(patch) });
  await f.app.mcp.access.set({ connectionId: id, read: true, writes: false });
  return id;
}

const failure = async (
  promise: Promise<unknown>,
): Promise<{ code: string; message: string; hint?: string }> => {
  try {
    await promise;
  } catch (error) {
    return error as { code: string; message: string; hint?: string };
  }
  throw new Error('expected the call to fail');
};

describe('opening a connection for an agent', () => {
  const f = useBridge();

  it('a connect error is a fixed code without the host, user or port, and no window is asked', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const id = await optedIn(f);
    const prompts: unknown[] = [];
    f.app.on('prompt.request', (prompt) => prompts.push(prompt));
    const a = await agent(f);
    const started = Date.now();
    const error = await failure(a.bridge.bridge.runQuery({ connectionId: id, sql: 'select 1' }));
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(`${error.message} ${error.hint ?? ''}`).not.toMatch(/127\.0\.0\.1|agent_user_x|:1\b|ECONNREFUSED/);
    expect(error.code).toMatch(/^(CONNECTION_REFUSED|SECRET_UNAVAILABLE|AUTH_FAILED|CONNECTION_TIMEOUT)$/);
    expect(prompts).toEqual([]);
  });

  it('a pre-connect connection is used only while open in the app', async () => {
    await f.app.mcp.setEnabled({ enabled: true });
    const id = await optedIn(f, {
      preConnect: {
        command: '/usr/bin/true',
        args: [],
        env: {},
        cwd: null,
        output: 'none',
        timeoutSeconds: 10,
      },
    });
    const a = await agent(f);
    await expect(a.bridge.bridge.runQuery({ connectionId: id, sql: 'select 1' })).rejects.toMatchObject({
      data: { reason: 'preConnectCommand' },
    });
    // Open in the app: the call goes on to the session (which this fake open doesn't have).
    const { connections } = runtimeInternals(f.core.services);
    vi.spyOn(connections, 'info').mockReturnValue({} as never);
    await expect(a.bridge.bridge.runQuery({ connectionId: id, sql: 'select 1' })).rejects.not.toMatchObject({
      data: { reason: 'preConnectCommand' },
    });
    vi.restoreAllMocks();
  });
});

describe('connectFailure', () => {
  it('keeps the code and replaces the driver’s text', () => {
    const driver = suiteError('CONNECTION_REFUSED', 'connect ECONNREFUSED 10.1.2.3:5432 as bob', {
      hint: 'Is bob allowed on 10.1.2.3?',
      engineCode: '08001',
    });
    const mapped = connectFailure(driver);
    expect(mapped.code).toBe('CONNECTION_REFUSED');
    expect(`${mapped.message} ${mapped.hint ?? ''}`).not.toMatch(/10\.1\.2\.3|bob|5432/);
  });

  it('keeps what a refused prompt says to do in the app', () => {
    const prompt = suiteError('READ_ONLY_VIOLATION', 'This needs a person to confirm it', {
      data: { reason: 'needsPrompt' },
    });
    expect(connectFailure(prompt)).toMatchObject({
      code: 'READ_ONLY_VIOLATION',
      data: { reason: 'needsPrompt' },
    });
    expect(connectFailure(new Error('raw text from somewhere'))).toMatchObject({
      code: 'INTERNAL',
      message: 'Connecting to the database failed',
    });
  });
});

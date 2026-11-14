import { PassThrough } from 'node:stream';

import { brand } from '@suite/brand';
import { describe, expect, it } from 'vitest';

import { runStdio } from '../src/main';

import { fakeBridge } from './fake-bridge';

function lines(stream: PassThrough): () => Promise<unknown> {
  let buffer = '';
  const queue: unknown[] = [];
  const waiting: ((message: unknown) => void)[] = [];
  stream.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8');
    let at: number;
    while ((at = buffer.indexOf('\n')) !== -1) {
      const message: unknown = JSON.parse(buffer.slice(0, at));
      buffer = buffer.slice(at + 1);
      const next = waiting.shift();
      if (next) next(message);
      else queue.push(message);
    }
  });
  return () =>
    queue.length > 0 ? Promise.resolve(queue.shift()) : new Promise((resolve) => waiting.push(resolve));
}

describe('runStdio', () => {
  it('serves MCP over stdin and stdout, and ends when stdin ends', async () => {
    const fake = fakeBridge();
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const next = lines(stdout);
    const done = runStdio({
      argv: ['--data-dir', fake.dataDir],
      env: {},
      cwd: '/work/shop',
      stdin,
      stdout,
      connect: fake.connect,
      platform: fake.platform,
      uid: fake.uid,
      files: fake.files,
    });
    const send = (message: object) => stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);

    send({
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'claude-code', version: '2.1.0' },
      },
    });
    const init = (await next()) as { result: { serverInfo: { name: string }; instructions: string } };
    expect(init.result.serverInfo.name).toBe(brand.executableName);
    expect(init.result.instructions).toContain('<untrusted-data-');
    send({ method: 'notifications/initialized' });
    send({ id: 2, method: 'tools/list' });
    const list = (await next()) as { result: { tools: { name: string }[] } };
    expect(list.result.tools.map((tool) => tool.name)).toContain('run_query');
    expect(fake.state.proves).toEqual([
      { root: '/work/shop', client: { name: 'claude-code', version: '2.1.0' } },
    ]);

    stdin.end();
    await expect(done).resolves.toBeUndefined();
  });

  it('refuses to start without --data-dir', async () => {
    const fake = fakeBridge();
    await expect(
      runStdio({
        argv: [],
        env: {},
        cwd: '/w',
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        connect: fake.connect,
      }),
    ).rejects.toThrow(/--data-dir/);
  });
});

import { PassThrough } from 'node:stream';

import { createFakeDriver } from '@suite/driver-api';
import { describe, expect, it, vi } from 'vitest';

import { serveStreams } from '../src';
import { wireParams } from './harness';

// The stdio server (WP 5.1 §3.9) over two PassThrough streams in place of process.stdin and process.stdout: it
// answers over stdout, writes nothing else there, and exits within 2 s of stdin's end (protocol §2.1).

const serve = () => {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const lines: string[] = [];
  stdout.setEncoding('utf8');
  stdout.on('data', (text: string) => lines.push(...text.split('\n').filter((line) => line !== '')));
  const exit = vi.fn<(code: number) => void>();
  const fake = createFakeDriver();
  const { closed } = serveStreams(
    [{ descriptor: fake.descriptor }],
    { driver: { name: 'Stdio driver', version: '0.1.0' } },
    { stdin, stdout, exit },
  );
  return { stdin, lines, exit, closed, fake };
};

const line = (message: unknown): string => `${JSON.stringify(message)}\n`;
const INITIALIZE = line({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocol: '1.0', maxMessageBytes: 1024 },
});

describe('serveStdio', () => {
  it('answers on stdout and exits when its stdin ends', async () => {
    const { stdin, lines, exit, closed } = serve();
    stdin.write(INITIALIZE);
    await vi.waitFor(() => expect(lines).toHaveLength(1));
    expect(JSON.parse(lines[0] ?? '')).toMatchObject({ jsonrpc: '2.0', id: 1, result: { protocol: '1.0' } });
    const started = performance.now();
    stdin.end();
    await closed;
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
    expect(performance.now() - started).toBeLessThan(2000);
    expect(lines).toHaveLength(1);
  });

  it('exits after the host sends exit, closing its sessions', async () => {
    const { stdin, lines, exit, fake } = serve();
    stdin.write(INITIALIZE);
    stdin.write(line({ jsonrpc: '2.0', method: 'initialized', params: {} }));
    stdin.write(
      line({
        jsonrpc: '2.0',
        id: 2,
        method: 'session.open',
        params: { engine: 'fake', params: wireParams() },
      }),
    );
    await vi.waitFor(() => expect(lines).toHaveLength(2));
    expect(fake.server.openSessions()).toBe(1);
    stdin.write(line({ jsonrpc: '2.0', method: 'exit', params: {} }));
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
    expect(fake.server.openSessions()).toBe(0);
  });

  it('stops on garbage from the host', async () => {
    const { stdin, exit } = serve();
    stdin.write('not json\n');
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
  });
});

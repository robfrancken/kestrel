import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { runPipe, type PipeEnd } from '#core/transfer/tools/run';

// Capture and snapshot design §10.2 (WP 13.19a): the pipe helper beside runTool. A dump tool's standard output goes
// straight into a restore tool's standard input, so no dump file is ever written; both start together, a failure of
// either kills the other, and cancel kills both. Node scripts stand in for the tools.

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const node = (
  script: string,
  ...args: string[]
): Omit<PipeEnd, 'onOutput'> & { lines: string[]; onOutput(line: string): void } => {
  const lines: string[] = [];
  return {
    command: process.execPath,
    args: ['-e', script, ...args],
    env: {},
    secrets: ['s3cret'],
    lines,
    onOutput: (line) => lines.push(line),
  };
};

/** Writes on and on until it is killed. */
const FOREVER_WRITER = "setInterval(() => process.stdout.write('x'.repeat(4096)), 5)";
/** Reads, and never ends, even at the end of its input. */
const FOREVER_READER = 'process.stdin.resume(); setInterval(() => {}, 1000)';

describe('runPipe', () => {
  it('pipes every byte of one tool’s output into the other’s input, counting them', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'suite-pipe-'));
    dirs.push(dir);
    const out = path.join(dir, 'count.txt');
    const bytes: number[] = [];
    await runPipe(
      node("process.stdout.write('a'.repeat(300000))"),
      node(
        "let n = 0; process.stdin.on('data', (c) => (n += c.length)); process.stdin.on('end', () => require('fs').writeFileSync(process.argv[1], String(n)))",
        out,
      ),
      new AbortController().signal,
      (count) => bytes.push(count),
    );
    expect(readFileSync(out, 'utf8')).toBe('300000');
    expect(bytes.at(-1)).toBe(300_000);
  });

  it('kills the reading tool when the writing one fails, and says which failed, its secrets scrubbed', async () => {
    const source = node("console.error('password s3cret refused'); process.exit(3)");
    const failure = runPipe(source, node(FOREVER_READER), new AbortController().signal);
    await expect(failure).rejects.toMatchObject({
      code: 'TOOL_FAILED',
      message: expect.stringContaining('exit code 3') as string,
    });
    await expect(failure).rejects.toMatchObject({ detail: expect.not.stringContaining('s3cret') as string });
    expect(source.lines.join('\n')).toContain('password *** refused');
  });

  it('kills the writing tool when the reading one fails', async () => {
    await expect(
      runPipe(
        node(FOREVER_WRITER),
        node('process.stdin.resume(); setTimeout(() => process.exit(4), 50)'),
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({
      code: 'TOOL_FAILED',
      message: expect.stringContaining('exit code 4') as string,
    });
  });

  it('kills both when cancelled', async () => {
    const abort = new AbortController();
    const piping = runPipe(node(FOREVER_WRITER), node(FOREVER_READER), abort.signal);
    setTimeout(() => abort.abort(), 100);
    await expect(piping).rejects.toMatchObject({ code: 'CANCELLED' });
  });

  it('starts nothing when already cancelled', async () => {
    const abort = new AbortController();
    abort.abort();
    await expect(runPipe(node(FOREVER_WRITER), node(FOREVER_READER), abort.signal)).rejects.toMatchObject({
      code: 'CANCELLED',
    });
  });
});

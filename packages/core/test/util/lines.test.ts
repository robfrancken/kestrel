import { PassThrough } from 'node:stream';

import { describe, expect, it } from 'vitest';

import { readLines } from '#core/util/lines';

// Cloud tunnels plan §3.4.1: a child's output, line by line, each cut to a bound, shared by the share tunnels and the
// cloud tunnel supervisor.

function collect(maxLine = 8): { stream: PassThrough; lines: string[] } {
  const stream = new PassThrough();
  const lines: string[] = [];
  readLines(stream, (line) => lines.push(line), maxLine);
  return { stream, lines };
}

const ended = (stream: PassThrough) =>
  new Promise<void>((resolve) => {
    stream.on('end', () => resolve());
    stream.end();
    stream.resume();
  });

describe('readLines', () => {
  it('splits on \\n and \\r\\n, across chunks', async () => {
    const { stream, lines } = collect(80);
    stream.write('one\r\ntw');
    stream.write('o\nthree\n');
    await ended(stream);
    expect(lines).toEqual(['one', 'two', 'three']);
  });

  it('emits the last partial line at the end, and nothing for an empty tail', async () => {
    const { stream, lines } = collect(80);
    stream.write('first\nlast');
    await ended(stream);
    expect(lines).toEqual(['first', 'last']);

    const empty = collect(80);
    empty.stream.write('only\n');
    await ended(empty.stream);
    expect(empty.lines).toEqual(['only']);
  });

  it('cuts each line, and keeps the pending partial bounded', async () => {
    const { stream, lines } = collect(4);
    stream.write('abcdefgh\n');
    stream.write('x'.repeat(10_000));
    stream.write('yz\n');
    await ended(stream);
    expect(lines).toEqual(['abcd', 'xxxx']);
    expect(lines.every((line) => line.length <= 4)).toBe(true);
  });

  it('decodes a character split across chunks', async () => {
    const { stream, lines } = collect(80);
    const bytes = Buffer.from('café\n', 'utf8');
    stream.write(bytes.subarray(0, 4));
    stream.write(bytes.subarray(4));
    await ended(stream);
    expect(lines).toEqual(['café']);
  });

  it('does nothing for no stream', () => {
    expect(() => readLines(null, () => undefined, 8)).not.toThrow();
  });
});

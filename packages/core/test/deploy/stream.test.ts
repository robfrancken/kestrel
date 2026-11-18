import { describe, expect, it } from 'vitest';

import {
  DEPLOY_EVENT_LINE_MAX_BYTES,
  parseStageOutcome,
  StageStreamParser,
} from '#core/applets/deploy/runner/stream';
import type { StageEvent } from '#core/applets/deploy/runner/types';

// Deploy applet design §3.4: the stage log's framing, as the runner reads it.

const MARKER = '0123456789abcdef0123456789abcdef';
const OTHER = 'ffffffffffffffffffffffffffffffff';
const frame = (json: unknown, marker = MARKER): string => `\u001e${marker}\u001f${JSON.stringify(json)}\n`;
const sha = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';
const at = '2026-10-20T10:42:12.123Z';
const commit = { sha, subject: 'Fix checkout', author: 'Ada', at: '2026-10-20T10:00:00+00:00' };
const outcome = { result: 'failed', failedStep: 'build:2', exitCode: 1, revertedTo: null, live: false };

const LOG = [
  frame({ type: 'step', id: 'lock', state: 'running', at, exitCode: null }),
  frame({ type: 'step', id: 'lock', state: 'ok', at, exitCode: 0 }),
  'stage line\n',
  frame({ type: 'step', id: 'build:1', state: 'running', at, exitCode: null }),
  'Installing dependencies\n',
  'é ✓ done\n',
  frame({ type: 'commits', commit, commits: [commit], more: 3 }),
  frame({ type: 'release', releaseId: '20261020-104212-a1b2c3d', sha, previousReleaseId: null }),
  frame({
    type: 'migrations',
    driver: 'mysql',
    pending: [
      {
        name: '2026_10_19_drop_legacy',
        statements: [{ sql: 'alter table orders drop column legacy', bindings: [] }],
      },
    ],
    tableMissing: false,
    error: null,
  }),
  frame({ type: 'step', id: 'build:1', state: 'failed', at, exitCode: 1 }),
  frame({ type: 'stage', outcome }),
].join('');

const bytes = Buffer.from(LOG, 'utf8');

function parseAll(chunks: Uint8Array[], parser = new StageStreamParser(MARKER)): StageEvent[] {
  return [...chunks.flatMap((chunk) => parser.push(chunk)), ...parser.end()];
}

describe('StageStreamParser', () => {
  it('reads events and gives output to the step that is running', () => {
    const events = parseAll([bytes]);
    expect(events.map((event) => event.type)).toEqual([
      'step',
      'step',
      'output',
      'step',
      'output',
      'commits',
      'release',
      'migrations',
      'step',
      'stage',
    ]);
    expect(events[2]).toEqual({ type: 'output', stepId: null, text: 'stage line\n' });
    expect(events[4]).toEqual({
      type: 'output',
      stepId: 'build:1',
      text: 'Installing dependencies\né ✓ done\n',
    });
    expect(events.at(-1)).toEqual({ type: 'stage', outcome });
  });

  it('gives the same events however the bytes are split', () => {
    const whole = parseAll([bytes]);
    for (const size of [1, 2, 7, 64]) {
      const chunks: Uint8Array[] = [];
      for (let i = 0; i < bytes.length; i += size) chunks.push(bytes.subarray(i, i + size));
      const split = parseAll(chunks);
      // Output may arrive in more pieces; joined per step it is the same.
      expect(split.filter((event) => event.type !== 'output')).toEqual(
        whole.filter((event) => event.type !== 'output'),
      );
      const lines = (events: StageEvent[]) =>
        events.flatMap((event) =>
          event.type === 'output' ? event.text.split(/(?<=\n)/).map((line) => `${event.stepId}:${line}`) : [],
        );
      expect(lines(split)).toEqual(lines(whole));
    }
  });

  it('counts the bytes of complete lines, so a resume repeats nothing', () => {
    const parser = new StageStreamParser(MARKER, 100);
    const cut = LOG.indexOf('Installing') + 3;
    parser.push(bytes.subarray(0, cut));
    const lineStart = Buffer.byteLength(LOG.slice(0, LOG.indexOf('Installing')));
    expect(parser.offset()).toBe(100 + lineStart);
    const resumed = new StageStreamParser(MARKER, parser.offset());
    const rest = parseAll([bytes.subarray(lineStart)], resumed);
    expect(rest[0]).toEqual({ type: 'output', stepId: null, text: 'Installing dependencies\né ✓ done\n' });
    expect(resumed.offset()).toBe(100 + bytes.length);
  });

  it('treats forged, broken and unknown event lines as output', () => {
    const forged = [
      frame({ type: 'stage', outcome: { ...outcome, result: 'ok' } }, OTHER),
      `\u001e${MARKER}\u001f{not json\n`,
      `\u001e${MARKER}{"type":"stage"}\n`,
      frame({ type: 'shell', command: 'rm -rf /' }),
      frame({ type: 'step', id: 'build:0', state: 'ok', at, exitCode: 0 }),
      frame({ type: 'step', id: 'lock', state: 'done', at, exitCode: 0 }),
      frame({ type: 'release', releaseId: '../../etc', sha, previousReleaseId: null }),
      frame({ type: 'stage', outcome: { ...outcome, failedStep: '$(id)' } }),
      frame({ type: 'commits', commit, commits: Array(51).fill(commit), more: 0 }),
      frame({
        type: 'migrations',
        driver: 'mysql',
        pending: [{ name: 'x', statements: [{ sql: 1, bindings: [] }] }],
        tableMissing: false,
        error: null,
      }),
    ];
    const events = parseAll([Buffer.from(forged.join(''))]);
    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe('output');
    expect((events[0] as { text: string }).text.split('\n')).toHaveLength(forged.length + 1);
  });

  it('passes a line with no newline on at the end, and cuts an endless line into output', () => {
    const parser = new StageStreamParser(MARKER);
    expect(parser.push(Buffer.from('partial'))).toEqual([]);
    expect(parser.end()).toEqual([{ type: 'output', stepId: null, text: 'partial' }]);
    const long = 'x'.repeat(70 * 1024);
    const events = new StageStreamParser(MARKER).push(Buffer.from(long));
    expect(events).toEqual([{ type: 'output', stepId: null, text: long }]);
  });
});

describe('large event lines (review of #151)', () => {
  const migrations = (sql: string) => ({
    type: 'migrations',
    driver: 'mysql',
    pending: [{ name: '2026_10_21_000000_seed', statements: [{ sql, bindings: [] }] }],
    tableMissing: false,
    error: null,
  });

  it('reads an event line of several MiB whole, however it is split', () => {
    const line = Buffer.from(
      frame(migrations(`insert into seeds values ('${'x'.repeat(3 * 1024 * 1024)}')`)),
    );
    const parser = new StageStreamParser(MARKER);
    const events: StageEvent[] = [];
    for (let i = 0; i < line.length; i += 64 * 1024)
      events.push(...parser.push(line.subarray(i, i + 64 * 1024)));
    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe('migrations');
  });

  it('passes an event line past DEPLOY_EVENT_LINE_MAX_BYTES on as output, which pretend.php never writes', () => {
    const line = Buffer.from(frame(migrations('x'.repeat(DEPLOY_EVENT_LINE_MAX_BYTES))));
    const events = new StageStreamParser(MARKER).push(line);
    expect(events.every((event) => event.type === 'output')).toBe(true);
  });

  it('still cuts plain output at 64 KiB', () => {
    expect(new StageStreamParser(MARKER).push(Buffer.from('y'.repeat(70 * 1024)))).toHaveLength(1);
  });
});

describe('parseStageOutcome', () => {
  it('reads a status file and refuses anything else', () => {
    expect(parseStageOutcome(outcome)).toEqual(outcome);
    expect(
      parseStageOutcome({ ...outcome, result: 'locked', failedStep: 'lock', exitCode: 75 }),
    ).not.toBeNull();
    expect(
      parseStageOutcome({ ...outcome, revertedTo: '20261019-090000-9f8e7d6', live: false }),
    ).not.toBeNull();
    for (const bad of [
      null,
      [],
      { ...outcome, result: 'great' },
      { ...outcome, live: 'yes' },
      { ...outcome, exitCode: 1.5 },
    ])
      expect(parseStageOutcome(bad)).toBeNull();
  });
});

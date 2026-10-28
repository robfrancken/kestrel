import {
  DEPLOY_LOG_SOURCE_KINDS,
  DEPLOY_LOG_UNAVAILABLE_REASONS,
  type DeployHistoryEntry,
  type DeployLogLine,
} from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import en from '../locales/en.json';
import {
  appendLines,
  canReadEarlier,
  fromRead,
  logRows,
  prependRead,
  type LogRow,
} from '../composables/logs';

// The Logs tab's rules (deploy Phase 4 plan §3.2, PR 5): each source's lines held up to a cap, older reads above and
// followed lines below, and the shown sources merged by time with the server's deploy markers between them.

const line = (text: string, at: string | null = null): DeployLogLine => ({ text, cut: false, at });

const entry = (deployId: string, startedAt: string, finishedAt: string): DeployHistoryEntry => ({
  deployId,
  kind: 'deploy',
  releaseId: `r-${deployId}`,
  sha: 'a'.repeat(40),
  branch: 'main',
  by: 'sam',
  startedAt,
  finishedAt,
  outcome: 'succeeded',
});

const texts = (rows: readonly LogRow[]): string[] =>
  rows.map((row) =>
    row.kind === 'line' ? `${row.source}:${row.text}` : `${row.edge}:${row.entry.deployId}`,
  );

describe('a source’s lines', () => {
  it('reads older lines above, appends followed ones below, and keeps keys stable', () => {
    let log = fromRead({ lines: [line('c'), line('d')], from: 200, atStart: false });
    expect(canReadEarlier(log)).toBe(true);
    log = prependRead(log, { lines: [line('a'), line('b')], from: 0, atStart: true });
    log = appendLines(log, [line('e')]);
    expect(log.lines.map((held) => held.text)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(new Set(log.lines.map((held) => held.seq)).size).toBe(5);
    expect(canReadEarlier(log)).toBe(false);
  });

  it('drops the oldest past the cap, and then can’t read earlier lines without a gap', () => {
    let log = fromRead({ lines: [line('a'), line('b')], from: 100, atStart: false });
    log = appendLines(log, [line('c'), line('d')], 3);
    expect(log.lines.map((held) => held.text)).toEqual(['b', 'c', 'd']);
    expect(log.from).toBeNull();
    expect(canReadEarlier(log)).toBe(false);
  });

  it('keeps only what fits of an older read, and then stops reading earlier', () => {
    let log = fromRead({ lines: [line('c'), line('d')], from: 100, atStart: false });
    log = prependRead(log, { lines: [line('a'), line('b')], from: 0, atStart: true }, 3);
    expect(log.lines.map((held) => held.text)).toEqual(['b', 'c', 'd']);
    expect(canReadEarlier(log)).toBe(false);
  });
});

describe('the rows', () => {
  it('merges the sources by time, a line without one keeping its neighbour’s, in each source’s own order', () => {
    const app = fromRead({
      lines: [
        line('app 1', '2026-10-28T10:00:00Z'),
        line('  #0 stack frame'),
        line('app 2', '2026-10-28T10:05:00Z'),
      ],
      from: 0,
      atStart: true,
    });
    const nginx = fromRead({
      lines: [line('nginx 1', '2026-10-28T10:02:00Z'), line('nginx 2', '2026-10-28T10:01:00Z')],
      from: 0,
      atStart: true,
    });
    const rows = logRows(
      [
        { source: 'app', log: app },
        { source: 'nginxError', log: nginx },
      ],
      [],
    );
    expect(texts(rows)).toEqual([
      'app:app 1',
      'app:  #0 stack frame',
      'nginxError:nginx 1',
      'nginxError:nginx 2',
      'app:app 2',
    ]);
    expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length);
  });

  it('puts each deploy’s start and finish between the lines, after the one live when the first line was written', () => {
    const app = fromRead({
      lines: [line('before', '2026-10-28T10:00:00Z'), line('after', '2026-10-28T10:10:00Z')],
      from: 0,
      atStart: true,
    });
    const history = [
      entry('d3', '2026-10-28T10:04:00Z', '2026-10-28T10:06:00Z'),
      entry('d2', '2026-10-28T09:00:00Z', '2026-10-28T09:02:00Z'),
      entry('d1', '2026-10-27T09:00:00Z', '2026-10-27T09:02:00Z'),
    ];
    expect(texts(logRows([{ source: 'app', log: app }], history))).toEqual([
      'finished:d2',
      'app:before',
      'started:d3',
      'finished:d3',
      'app:after',
    ]);
  });

  it('shows only the newest marker when no line has a time', () => {
    const app = fromRead({ lines: [line('no time')], from: 0, atStart: true });
    const history = [
      entry('d2', '2026-10-28T09:00:00Z', '2026-10-28T09:02:00Z'),
      entry('d1', '2026-10-27T09:00:00Z', '2026-10-27T09:02:00Z'),
    ];
    expect(texts(logRows([{ source: 'app', log: app }], history))).toEqual(['finished:d2', 'app:no time']);
  });

  it('strips control and bidi characters from a marker’s author and branch', () => {
    // Review of #412, item 5: both come from the Server's history.
    const app = fromRead({ lines: [line('no time')], from: 0, atStart: true });
    const history = [
      {
        ...entry('d1', '2026-10-27T09:00:00Z', '2026-10-27T09:02:00Z'),
        by: 'sam\u202e\u001b[31m',
        branch: 'main\u2066x\n',
      },
    ];
    const [marker] = logRows([{ source: 'app', log: app }], history);
    expect(marker).toMatchObject({ kind: 'marker', entry: { by: 'sam', branch: 'mainx' } });
  });

  it('shows no markers without lines', () => {
    expect(logRows([], [entry('d1', '2026-10-27T09:00:00Z', '2026-10-27T09:02:00Z')])).toEqual([]);
  });
});

describe('the words', () => {
  const logs = en.deploy.logs as Record<string, unknown>;

  it('names every source kind and every reason a source can’t be read', () => {
    for (const kind of DEPLOY_LOG_SOURCE_KINDS)
      expect((logs['source'] as Record<string, unknown>)[kind]).toEqual(expect.any(String));
    for (const reason of DEPLOY_LOG_UNAVAILABLE_REASONS)
      expect((logs['unavailable'] as Record<string, unknown>)[reason]).toEqual(expect.any(String));
  });

  it('says a root login is why the app log isn’t read', () => {
    // Review of #412, item 3: the core marks the app log unsafeLogPath for a root login (#405).
    expect(en.deploy.logs.unavailable.unsafeLogPath).toContain('this login is root');
  });

  it('words the logs’ refusals', () => {
    const reasons = en.deploy.reason as Record<string, unknown>;
    for (const reason of ['followLimit', 'sourceUnavailable'])
      expect(reasons[reason]).toEqual(expect.any(String));
  });
});

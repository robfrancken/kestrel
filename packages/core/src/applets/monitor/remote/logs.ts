import type { MonitorLogSourceReason } from '@suite/contracts';

import { parseCheck, type LogSource, type LogUnavailableReason } from '#core/servers/logs/scripts';
import type { LogChunk } from '../seams';
import { count, type Framed } from '#core/servers/frame';
import type { CyclePlan, PlannedFile } from './plan';
import type { DockerState, FileState, JournalState } from './types';
import { CURSOR_PATTERN } from './values';

// The cycle's log text (monitor applet design §4.4 "Log chunks"): each file source's bytes since its cursor, as
// base64 so log text can never forge a frame, masked on the Server with the app's `.env`; the journal's JSON lines
// after their cursor, split by unit into each unit's source; Docker's lines. A file is consumed to its last newline
// (monitor.sh says how many bytes), so the next cycle starts on a whole line; the rest of a rotated file's `.1` comes
// first in its chunk. Root's files pass the shared safe-read check (servers/logs) in this same read; one that fails it
// has its bytes dropped and is reported unavailable. Through the monitor login's read helper, the helper runs that check
// itself (its `stat`), and a file its sources file doesn't list needs sudo. Every source read gets a chunk, empty or
// not, so its cursor moves.

export interface ChunksRead {
  chunks: LogChunk[];
  unavailable: { sourceId: string; reason: MonitorLogSourceReason }[];
}

type RootVerdict = Extract<MonitorLogSourceReason, 'missing' | 'sudoRequired' | 'unsafeLogPath'> | null;

const decode = (base64: string): string => Buffer.from(base64, 'base64').toString('utf8');

/** The verdict of the shared check on root's files and their `.1`, by path. */
export function rootVerdicts(
  output: string,
  marker: string,
  paths: readonly string[],
): Map<string, RootVerdict> {
  const sources: LogSource<LogUnavailableReason>[] = paths.flatMap((path) =>
    [path, `${path}.1`].map((p) => ({ id: p, kind: 'file', path: p, root: true, reason: null })),
  );
  const verdicts = new Map<string, RootVerdict>();
  for (const checked of parseCheck(output, marker, sources))
    verdicts.set(checked.path, checked.available ? null : (checked.reason ?? 'missing'));
  return verdicts;
}

/**
 * The read helper's verdicts on root's files (its `stat`: `<id> 0|1 <inode> <size>`, or `missing`, `refused`,
 * `unlisted`), by path and `.1` as rootVerdicts gives them; a file it didn't answer for needs sudo.
 */
export function helperVerdicts(
  framed: Framed,
  files: readonly { id: string; path: string }[],
): Map<string, RootVerdict> {
  const paths = new Map(files.map((file) => [file.id, file.path]));
  const verdicts = new Map<string, RootVerdict>();
  const said: Record<string, [suffix: string, verdict: RootVerdict]> = {
    '0': ['', null],
    '1': ['.1', null],
    missing: ['', 'missing'],
    refused: ['', 'unsafeLogPath'],
    unlisted: ['', 'sudoRequired'],
  };
  for (const [id = '', which = ''] of framed.rows('hstat')) {
    const path = paths.get(id);
    const verdict = Object.hasOwn(said, which) ? said[which] : undefined;
    if (path !== undefined && verdict !== undefined) verdicts.set(`${path}${verdict[0]}`, verdict[1]);
  }
  for (const file of files) if (!verdicts.has(file.path)) verdicts.set(file.path, 'sudoRequired');
  return verdicts;
}

function files(
  framed: Framed,
  output: string,
  marker: string,
  planned: readonly PlannedFile[],
  helper: boolean,
): ChunksRead {
  const read: ChunksRead = { chunks: [], unavailable: [] };
  const rooted = planned.filter((file) => file.root);
  const checked = framed.has('root');
  const verdicts = !checked
    ? new Map<string, RootVerdict>()
    : helper
      ? helperVerdicts(framed, rooted)
      : rootVerdicts(
          output,
          marker,
          rooted.map((file) => file.path),
        );
  const stats = new Map(framed.rows('fstat').map(([id = '', inode = '']) => [id, inode]));
  const skips = new Map(framed.rows('skip').map(([id = '', bytes = '']) => [id, count(bytes) ?? 0]));
  const gone = new Set(framed.rows('gone').map(([id = '']) => id));
  const pieces = new Map<string, { inode: string; start: number; used: number; text: string }[]>();
  for (const [id = '', inode = '', start = '', used = '', base64 = ''] of framed.rows('chunk')) {
    const from = count(start);
    const bytes = count(used);
    if (!/^\d{1,20}$/.test(inode) || from === null || bytes === null || !/^[A-Za-z0-9+/=]*$/.test(base64))
      continue;
    const list = pieces.get(id) ?? [];
    list.push({ inode, start: from, used: bytes, text: decode(base64) });
    pieces.set(id, list);
  }
  for (const file of planned) {
    if (file.root) {
      const verdict = checked ? verdicts.get(file.path) : 'sudoRequired';
      if (verdict !== null) {
        read.unavailable.push({ sourceId: file.id, reason: verdict ?? 'missing' });
        continue;
      }
    }
    if (gone.has(file.id)) {
      read.unavailable.push({ sourceId: file.id, reason: 'missing' });
      continue;
    }
    const inode = stats.get(file.id);
    const own = pieces.get(file.id) ?? [];
    const main = own.find((piece) => piece.inode === inode);
    if (inode === undefined || !main) continue;
    // The rest of the rotated `.1`, when root's check let it be read too.
    const rotated = own.filter(
      (piece) => piece !== main && (!file.root || verdicts.get(`${file.path}.1`) === null),
    );
    const cursor: FileState = { offset: main.start + main.used, inode };
    read.chunks.push({
      sourceId: file.id,
      text: [...rotated, main].map((piece) => piece.text).join(''),
      cursor,
      skippedBytes: file.fresh ? 0 : (skips.get(file.id) ?? 0),
      backfill: file.fresh,
    });
  }
  return read;
}

/** Each JSON line's unit and cursor, when it is JSON. */
function entries(lines: readonly string[]): { line: string; unit: string | null; cursor: string | null }[] {
  return lines.map((line) => {
    try {
      const entry = JSON.parse(line) as { _SYSTEMD_UNIT?: unknown; __CURSOR?: unknown };
      return {
        line,
        unit: typeof entry._SYSTEMD_UNIT === 'string' ? entry._SYSTEMD_UNIT : null,
        cursor:
          typeof entry.__CURSOR === 'string' && CURSOR_PATTERN.test(entry.__CURSOR) ? entry.__CURSOR : null,
      };
    } catch {
      // A line cut at the frame's limit isn't JSON: left out.
      return { line, unit: null, cursor: null };
    }
  });
}

/** The cursor to start after next time: the last entry's, the kept one when nothing came, none when refused. */
function nextCursor(read: ReturnType<typeof entries>, kept: string | null, failed: boolean): string | null {
  if (failed) return null;
  for (let i = read.length - 1; i >= 0; i--) if (read[i]!.cursor !== null) return read[i]!.cursor;
  return kept;
}

const text = (lines: readonly string[]): string => (lines.length === 0 ? '' : `${lines.join('\n')}\n`);

function journals(framed: Framed, plan: CyclePlan): LogChunk[] {
  const chunks: LogChunk[] = [];
  if (plan.journal.units.length > 0 && framed.has('jstatus')) {
    const read = entries(framed.lines('j'));
    const at = nextCursor(read, plan.journal.cursor, framed.value('jstatus') !== '0');
    const units = plan.journal.units.join(' ');
    const cursor: JournalState | null = at === null ? null : { cursor: at, units };
    for (const [unit, sourceId] of plan.journal.ids)
      chunks.push({
        sourceId,
        text: text(read.filter((entry) => entry.unit === unit).map((entry) => entry.line)),
        cursor,
        skippedBytes: 0,
        backfill: plan.journal.cursor === null,
      });
  }
  if (plan.kernel && framed.has('kstatus')) {
    const read = entries(framed.lines('k'));
    const at = nextCursor(read, plan.kernel.cursor, framed.value('kstatus') !== '0');
    const cursor: JournalState | null = at === null ? null : { cursor: at, units: '' };
    chunks.push({
      sourceId: plan.kernel.id,
      text: text(read.filter((entry) => entry.cursor !== null).map((entry) => entry.line)),
      cursor,
      skippedBytes: 0,
      backfill: plan.kernel.cursor === null,
    });
  }
  return chunks;
}

function docker(framed: Framed, plan: CyclePlan, serverSeconds: number): LogChunk[] {
  const lines = new Map<string, string[]>();
  for (const row of framed.rows('dline')) {
    const [id = '', line] = row;
    if (row.length !== 2 || line === undefined) continue;
    const list = lines.get(id) ?? [];
    list.push(line);
    lines.set(id, list);
  }
  return plan.docker.map((source) => {
    const cursor: DockerState = { since: serverSeconds };
    return {
      sourceId: source.id,
      text: text(lines.get(source.id) ?? []),
      cursor,
      skippedBytes: 0,
      backfill: source.since === null,
    };
  });
}

/** The cycle's chunks, with the sources it couldn't read and why. */
export function parseChunks(
  framed: Framed,
  output: string,
  marker: string,
  plan: CyclePlan,
  options: { serverSeconds: number; root: boolean; helper: boolean },
): ChunksRead {
  const planned = options.root ? plan.files : plan.files.filter((file) => !file.root);
  const read = files(framed, output, marker, planned, options.helper);
  return {
    chunks: [
      ...read.chunks,
      ...journals(framed, plan),
      ...(options.root ? docker(framed, plan, options.serverSeconds) : []),
    ],
    unavailable: [
      ...plan.refused.map((sourceId) => ({ sourceId, reason: 'unusualPath' as const })),
      ...plan.unsafe.map((sourceId) => ({ sourceId, reason: 'unsafeLogPath' as const })),
      ...(options.root
        ? []
        : plan.files
            .filter((file) => file.root)
            .map((file) => ({ sourceId: file.id, reason: 'sudoRequired' as const }))),
      ...(options.root
        ? []
        : plan.docker.map((source) => ({ sourceId: source.id, reason: 'sudoRequired' as const }))),
      ...read.unavailable,
    ],
  };
}

import type { MonitorLogSourceReason } from '@suite/contracts';

import { parseCheck, type LogSource } from '#core/servers/logs/scripts';
import { count, type Framed } from './frame';
import type { CycleRead, FileChunk, SourceCursor } from './types';
import { CURSOR_PATTERN, UNIT_PATTERN } from './values';

// The cycle's log text (monitor applet design §4.4 "Log chunks"): each file source's bytes since its offset, as
// base64 so log text can never forge a frame, masked on the Server with the app's `.env`; the journal's JSON lines
// after their cursor; Docker's lines. A file is consumed to its last newline (monitor.sh says how many bytes), so the
// next cycle starts on a whole line. Root's sources pass the shared safe-read check (servers/logs) in this same read;
// one that fails it has its bytes dropped, though the last cycle's check let them be read.

type FileCursor = Extract<SourceCursor, { origin: 'file' }>;

const decode = (base64: string): string => Buffer.from(base64, 'base64').toString('utf8');

/** The verdict of the shared check on root's sources and their `.1`. */
function rootVerdicts(
  output: string,
  marker: string,
  rooted: readonly FileCursor[],
): Map<string, LogUnavailable> {
  const sources: LogSource[] = rooted.flatMap((source) => [
    { id: source.path, kind: 'file', path: source.path, root: true, reason: null },
    { id: `${source.path}.1`, kind: 'file', path: `${source.path}.1`, root: true, reason: null },
  ]);
  const verdicts = new Map<string, LogUnavailable>();
  for (const checked of parseCheck(output, marker, sources))
    verdicts.set(checked.path, checked.available ? null : (checked.reason ?? 'missing'));
  return verdicts;
}
type LogUnavailable = Extract<MonitorLogSourceReason, 'missing' | 'sudoRequired' | 'unsafeLogPath'> | null;

/** The file sources' chunks, the ones that couldn't be read, and root's that may be read next cycle. */
export function parseFiles(
  framed: Framed,
  output: string,
  marker: string,
  sources: readonly FileCursor[],
): Pick<CycleRead, 'files' | 'unavailable' | 'safe'> {
  const rooted = sources.filter((source) => source.root);
  const checked = framed.has('root');
  const verdicts = checked ? rootVerdicts(output, marker, rooted) : new Map<string, LogUnavailable>();
  const byId = new Map(sources.map((source) => [source.id, source]));
  const files: FileChunk[] = [];
  const unavailable: CycleRead['unavailable'] = [];
  const stats = new Map(framed.rows('fstat').map(([id = '', inode = '']) => [id, inode]));
  const gaps = new Map(framed.rows('gap').map(([id = '', why = '']) => [id, why]));
  const skips = new Map(framed.rows('skip').map(([id = '', bytes = '']) => [id, count(bytes) ?? 0]));

  for (const source of rooted) {
    const verdict = checked ? verdicts.get(source.path) : 'sudoRequired';
    if (verdict) unavailable.push({ id: source.id, reason: verdict });
  }
  for (const [id = ''] of framed.rows('gone')) if (byId.has(id)) unavailable.push({ id, reason: 'missing' });

  for (const [id = '', inode = '', startText = '', usedText = '', base64 = ''] of framed.rows('chunk')) {
    const source = byId.get(id);
    const start = count(startText);
    const used = count(usedText);
    if (
      !source ||
      !/^\d{1,20}$/.test(inode) ||
      start === null ||
      used === null ||
      !/^[A-Za-z0-9+/=]*$/.test(base64)
    )
      continue;
    const rotated = inode !== stats.get(id);
    if (source.root && verdicts.get(rotated ? `${source.path}.1` : source.path) !== null) continue;
    files.push({
      id,
      text: decode(base64),
      start,
      inode,
      offset: start + used,
      skippedBytes: rotated ? 0 : (skips.get(id) ?? 0),
      gap: rotated
        ? null
        : gaps.get(id) === 'rotated'
          ? 'rotated'
          : gaps.get(id) === 'truncated'
            ? 'truncated'
            : null,
      rotated,
    });
  }
  const safe = rooted
    .filter((source) => checked && verdicts.get(source.path) === null)
    .map((source) => source.id);
  return { files, unavailable, safe };
}

/** The last entry's `__CURSOR`, when it is one. */
function lastCursor(lines: readonly string[]): string | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const entry = JSON.parse(lines[i]!) as { __CURSOR?: unknown };
      if (typeof entry.__CURSOR === 'string' && CURSOR_PATTERN.test(entry.__CURSOR)) return entry.__CURSOR;
    } catch {
      // A line cut at the frame's limit isn't JSON; an earlier one may hold the cursor.
    }
  }
  return null;
}

/** The units' journal and the kernel's, each with the cursor to start after next time. */
export function parseJournals(
  framed: Framed,
  sources: readonly SourceCursor[],
): Pick<CycleRead, 'journal' | 'kernelJournal'> {
  const units = sources.find((source) => source.origin === 'journal' && !source.kernel);
  const kernel = sources.find((source) => source.origin === 'journal' && source.kernel);
  const unitsSent = framed.value('junits') ?? '';
  const journal =
    units && framed.has('jstatus')
      ? (() => {
          const lines = framed.lines('j');
          const failed = framed.value('jstatus') !== '0';
          return {
            lines,
            cursor: lastCursor(lines) ?? (failed ? null : units.origin === 'journal' ? units.cursor : null),
            units: unitsSent.split(' ').every((unit) => UNIT_PATTERN.test(unit)) ? unitsSent : '',
            reset: failed,
          };
        })()
      : null;
  const kernelJournal =
    kernel && framed.has('kstatus')
      ? (() => {
          const lines = framed.lines('k');
          const failed = framed.value('kstatus') !== '0';
          return {
            lines,
            cursor: lastCursor(lines) ?? (failed ? null : kernel.origin === 'journal' ? kernel.cursor : null),
            reset: failed,
          };
        })()
      : null;
  return { journal, kernelJournal };
}

/** Docker's lines per container source. */
export function parseDocker(framed: Framed, sources: readonly SourceCursor[]): CycleRead['docker'] {
  const ids = new Set(sources.filter((source) => source.origin === 'docker').map((source) => source.id));
  const lines = new Map<string, string[]>();
  for (const row of framed.rows('dline')) {
    const [id = '', line] = row;
    if (row.length !== 2 || line === undefined || !ids.has(id)) continue;
    const list = lines.get(id) ?? [];
    list.push(line);
    lines.set(id, list);
  }
  return [...lines].map(([id, list]) => ({ id, lines: list }));
}

import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';

import type { StatementSummary } from '@suite/contracts';
import type { SqlDialect } from '@suite/driver-api';
import { classify, createStatementStream, type StatementRange } from '@suite/sql-tools';

import { newlines, throwIfCancelled } from '../common';
import { StrictDecoder } from '../decode';
import { ioError } from '../io';

// Reading SQL files statement by statement (WP 2.5 item 4): the file streams through createStatementStream, so memory
// stays bounded by the longest statement, whatever the file size. The file is UTF-8, and a byte that isn't valid stops
// the read at its line (hunt 8 F5): text the core runs is never replaced with U+FFFD.

/** Statements the confirmation summarizes. */
export const SUMMARY_STATEMENTS = 1000;
/**
 * Characters of each statement shown in the confirmation. Dumps hold statements of megabytes; the confirmation shows
 * their start, and the classification covers the whole statement.
 */
export const SUMMARY_SQL_CHARS = 2000;

/**
 * The text shown for a statement, as a copy: a slice of the statement (or of the chunk it came in) keeps all of it
 * alive in V8, so a dump's first 1,000 statements would stay in memory.
 */
const shown = (sql: string): string =>
  Buffer.from(sql.length > SUMMARY_SQL_CHARS ? `${sql.slice(0, SUMMARY_SQL_CHARS)}…` : sql, 'utf8').toString(
    'utf8',
  );

export interface FileStatement {
  range: StatementRange;
  /** 1-based line the statement starts on. */
  line: number;
  /** Bytes of the file read when the statement was found. */
  bytes: number;
}

export interface ReadOptions {
  /**
   * Reads a byte that isn't valid UTF-8 as U+FFFD instead of stopping: only for the summary of a file the core
   * doesn't run itself (a restore tool runs the file's bytes, in the encoding the dump names).
   */
  replaceInvalid?: boolean;
}

/** What the error tells the user: Run SQL file has no encoding to choose. */
const UTF8_ONLY = 'SQL files must be UTF-8: save the file as UTF-8 and try again.';

/** Like StrictDecoder, but a byte that isn't valid reads as U+FFFD. */
function replacingDecoder(): Pick<StrictDecoder, 'decode' | 'end'> {
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  return { decode: (chunk) => decoder.decode(chunk, { stream: true }), end: () => decoder.decode() };
}

/** The text of `filePath` chunk by chunk, past a byte-order mark, with the bytes of the file read so far. */
async function* fileText(
  filePath: string,
  options: ReadOptions,
): AsyncGenerator<{ text: string; bytes: number }> {
  const decoder = options.replaceInvalid ? replacingDecoder() : new StrictDecoder('utf8', UTF8_ONLY);
  const file = createReadStream(filePath);
  let bytes = 0;
  let first = true;
  try {
    for await (const chunk of file as AsyncIterable<Buffer>) {
      bytes += chunk.length;
      let text = decoder.decode(chunk);
      if (first && text.startsWith('\uFEFF')) text = text.slice(1);
      first = false;
      yield { text, bytes };
    }
    yield { text: decoder.end(), bytes };
  } catch (error) {
    throw ioError(error, `Reading ${filePath}`);
  } finally {
    file.destroy();
  }
}

/** Reads `filePath` to its end, so a byte that isn't valid UTF-8 anywhere in it stops a run before it starts. */
export async function checkFileText(filePath: string, signal: AbortSignal): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- only the reading matters
  for await (const _chunk of fileText(filePath, {})) throwIfCancelled(signal);
}

/** The statements of `filePath`, in order. */
export async function* fileStatements(
  filePath: string,
  dialect: SqlDialect,
  options: ReadOptions = {},
): AsyncGenerator<FileStatement> {
  const stream = createStatementStream(dialect);
  // Text after the last statement found, for line numbers.
  let pending = '';
  let pendingStart = 0;
  let pendingLine = 1;
  let bytes = 0;
  const located = (ranges: StatementRange[]): FileStatement[] =>
    ranges.map((range) => {
      const line = pendingLine + newlines(pending.slice(0, range.start - pendingStart));
      pendingLine += newlines(pending.slice(0, range.end - pendingStart));
      pending = pending.slice(range.end - pendingStart);
      pendingStart = range.end;
      return { range, line, bytes };
    });
  for await (const chunk of fileText(filePath, options)) {
    bytes = chunk.bytes;
    pending += chunk.text;
    yield* located(stream.push(chunk.text));
  }
  yield* located(stream.end());
}

export interface SqlFileSummary {
  /** The first SUMMARY_STATEMENTS statements; offsets are in the file's text. */
  statements: StatementSummary[];
  /** Whether `statements` covers the whole file. */
  complete: boolean;
  size: number;
  mtimeMs: number;
}

export async function summarizeSqlFile(
  filePath: string,
  dialect: SqlDialect,
  options: ReadOptions = {},
): Promise<SqlFileSummary> {
  const info = await stat(filePath).catch((error: unknown) => {
    throw ioError(error, `Opening ${filePath}`);
  });
  if (!info.isFile()) throw ioError(null, `Opening ${filePath}`);
  const statements: StatementSummary[] = [];
  let complete = true;
  for await (const { range } of fileStatements(filePath, dialect, options)) {
    if (statements.length === SUMMARY_STATEMENTS) {
      complete = false;
      break;
    }
    statements.push({
      index: statements.length,
      sql: shown(range.text),
      start: range.start,
      end: range.end,
      classification: classify(range.text, dialect),
    });
  }
  return { statements, complete, size: info.size, mtimeMs: info.mtimeMs };
}

/**
 * The confirmation's closing entry when the file goes on past the summary. The statements after it are not
 * classified up front, so the gate treats them as possibly destructive: it confirms at every level that confirms
 * anything, and asks for the typed name on production. (At readOnly the job checks each later statement instead.)
 */
export function moreStatementsNotShown(index: number): StatementSummary {
  const sql = `-- … more statements not shown (the file goes on past statement ${SUMMARY_STATEMENTS.toLocaleString('en')})`;
  return {
    index,
    sql,
    start: 0,
    end: 0,
    classification: { kind: 'unknown', destructive: true, reasons: ['unknownStatement'], returnsRows: false },
  };
}

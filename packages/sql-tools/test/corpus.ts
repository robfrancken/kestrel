import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Classification, SafetyReason, StatementKind } from '@suite/contracts';

import type { SqlDialect, StatementRange } from '../src/types';

// Loads the corpus in test/corpus (see its README). Shared by corpus.test.ts and the stream property test.

export const CORPUS_DIR = join(import.meta.dirname, 'corpus');
export const DIALECTS: SqlDialect[] = [
  'postgres',
  'mysql',
  'mariadb',
  'sqlite',
  'generic',
  'duckdb',
  'sqlserver',
  'cockroachdb',
  'redshift',
  'clickhouse',
];

export interface ExpectedClassification {
  kind: StatementKind;
  reasons?: SafetyReason[];
  returnsRows?: boolean;
}

/** A `statementAt` probe: the cursor at `offset`, or right after the first `after`, or right before the first `before`. */
export interface CursorProbe {
  offset?: number;
  after?: string;
  before?: string;
  text: string | null;
}

export interface CorpusCase {
  /** `<dialect>/<file>` for a whole file, `<dialect>/<file> › <name>` for a case in a cases file. */
  id: string;
  dialect: SqlDialect;
  file: string;
  sql: string;
  /** The expected statements. Whole files also pin the ranges. */
  statements: { start?: number; end?: number; text: string }[];
  classify?: ExpectedClassification[];
  at?: CursorProbe[];
  /** Set while a case is known to fail; the harness then expects it to fail, so fixing it flips the test red. */
  knownFailure?: string;
}

interface CaseEntry {
  sql?: string;
  statements?: string[];
  classify?: ExpectedClassification[];
  at?: CursorProbe[];
  knownFailure?: string;
}

interface FileEntry {
  source: string;
  statements: StatementRange[];
  knownFailure?: string;
}

const MARKER = /^-- @case: (.+)$/;

/** The default expectation for a case: its text as one statement, without a final `;`. */
const single = (sql: string): string[] => {
  const text = sql.trim().replace(/;$/, '').trimEnd();
  return text ? [text] : [];
};

function readCases(dialect: SqlDialect, file: string): CorpusCase[] {
  const path = join(CORPUS_DIR, dialect, file);
  const expected = JSON.parse(readFileSync(path.replace(/\.sql$/, '.expected.json'), 'utf8')) as Record<
    string,
    CaseEntry
  >;
  const cases = new Map<string, string[]>();
  let current: string[] | null = null;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const marker = MARKER.exec(line);
    if (marker?.[1]) {
      if (cases.has(marker[1])) throw new Error(`${file}: duplicate case "${marker[1]}"`);
      current = [];
      cases.set(marker[1], current);
    } else {
      current?.push(line);
    }
  }
  const missing = [...cases.keys()].filter((name) => !(name in expected));
  const extra = Object.keys(expected).filter((name) => !cases.has(name));
  if (missing.length || extra.length) {
    throw new Error(
      `${file}: cases without expectations [${missing.join(', ')}], expectations without cases [${extra.join(', ')}]`,
    );
  }
  return [...cases].map(([name, lines]) => {
    const entry = expected[name] ?? {};
    const sql = entry.sql ?? lines.join('\n').replace(/\n$/, '');
    return {
      id: `${dialect}/${file} › ${name}`,
      dialect,
      file,
      sql,
      statements: (entry.statements ?? single(sql)).map((text) => ({ text })),
      classify: entry.classify,
      at: entry.at,
      knownFailure: entry.knownFailure,
    };
  });
}

function readFile(dialect: SqlDialect, file: string): CorpusCase {
  const path = join(CORPUS_DIR, dialect, file);
  const expected = JSON.parse(readFileSync(path.replace(/\.sql$/, '.expected.json'), 'utf8')) as FileEntry;
  return {
    id: `${dialect}/${file}`,
    dialect,
    file,
    sql: readFileSync(path, 'utf8'),
    statements: expected.statements,
    knownFailure: expected.knownFailure,
  };
}

/** Every case in the corpus, in a stable order. */
export function loadCorpus(): CorpusCase[] {
  return DIALECTS.flatMap((dialect) =>
    readdirSync(join(CORPUS_DIR, dialect))
      .filter((file) => file.endsWith('.sql'))
      .sort()
      .flatMap((file) =>
        file.endsWith('.cases.sql') ? readCases(dialect, file) : [readFile(dialect, file)],
      ),
  );
}

/** The source files of the corpus (whole files, not cases), for tests that feed whole files. */
export function corpusFiles(): { id: string; dialect: SqlDialect; sql: string }[] {
  return DIALECTS.flatMap((dialect) =>
    readdirSync(join(CORPUS_DIR, dialect))
      .filter((file) => file.endsWith('.sql'))
      .sort()
      .map((file) => ({
        id: `${dialect}/${file}`,
        dialect,
        sql: readFileSync(join(CORPUS_DIR, dialect, file), 'utf8'),
      })),
  );
}

/** The cursor offset a probe describes. */
export function probeOffset(sql: string, probe: CursorProbe): number {
  if (probe.offset !== undefined) return probe.offset;
  const needle = probe.after ?? probe.before ?? '';
  const at = sql.indexOf(needle);
  if (at < 0) throw new Error(`probe text not found: ${needle}`);
  return probe.after !== undefined ? at + needle.length : at;
}

/** The full classification an expectation describes; `destructive` follows from the reasons (spec 02 §2.8). */
export const fullClassification = (expected: ExpectedClassification): Classification => {
  const reasons = expected.reasons ?? [];
  return {
    kind: expected.kind,
    destructive: reasons.some((reason) => reason !== 'unknownStatement'),
    reasons,
    returnsRows: expected.returnsRows ?? false,
  };
};

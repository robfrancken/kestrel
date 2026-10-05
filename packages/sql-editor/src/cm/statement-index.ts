import type { ChangeSet, Text } from '@codemirror/state';
import { splitStatements, statementAt, type SqlDialect, type StatementRange } from '@suite/sql-tools';

// The document's statements, kept up to date incrementally (WP 1.10 item 3). Splitting restarts cleanly right after
// a statement's `;` delimiter, so an edit only needs the statements around it re-split: from the delimiter before
// the edit to a delimiter after it that is still a delimiter once re-split (an edit that opens a string or a comment
// pushes that boundary further, up to the end of the document).

export interface Piece {
  start: number;
  /** Exclusive; excludes the delimiter (as sql-tools' StatementRange). */
  end: number;
  /** After the `;` delimiter, or `end` when the statement has none (only the last one can lack it). */
  delimiterEnd: number;
}

const hasDelimiter = (piece: Piece): boolean => piece.delimiterEnd > piece.end;

/** Turns ranges split from `text` (which starts at document offset `base`) into pieces. */
function toPieces(text: string, ranges: StatementRange[], base: number): Piece[] {
  return ranges.map((range) => {
    let i = range.end;
    while (i < text.length && /\s/.test(text.charAt(i))) i++;
    const delimiterEnd = text.charAt(i) === ';' ? i + 1 : range.end;
    return { start: base + range.start, end: base + range.end, delimiterEnd: base + delimiterEnd };
  });
}

/** Whether `text`'s final `;` is a real delimiter, so the splitter's state after it is clean. */
function endsCleanly(text: string, ranges: StatementRange[]): boolean {
  if (!text.endsWith(';')) return false;
  const lastEnd = ranges.at(-1)?.end ?? 0;
  return lastEnd <= text.length - 1 && text.slice(lastEnd, text.length - 1).trim() === '';
}

export interface StatementIndexOptions {
  /** Documents shorter than this are re-split whole on every change, which is simpler and as fast. */
  incrementalFrom?: number;
  /** About how much text one step of a first build splits (`startBuild`). */
  buildChunk?: number;
}

interface Build {
  doc: Text;
  text: string;
  /** Where the next step starts: right after a delimiter, so splitting restarts cleanly there. */
  position: number;
  list: Piece[];
}

export class StatementIndex {
  private list: Piece[] = [];
  private doc: Text | null = null;
  private readonly incrementalFrom: number;
  private readonly buildChunk: number;
  private build: Build | null = null;

  constructor(
    private dialect: SqlDialect,
    options: StatementIndexOptions = {},
  ) {
    this.incrementalFrom = options.incrementalFrom ?? 50_000;
    this.buildChunk = options.buildChunk ?? 64_000;
  }

  /** Whether a first build started with `startBuild` is still running. */
  get building(): boolean {
    return this.build !== null;
  }

  /** Whether `doc` is large enough to build in steps instead of at once. */
  isLarge(doc: Text): boolean {
    return doc.length >= this.incrementalFrom;
  }

  /**
   * Starts indexing `doc` in steps (`buildStep`), so a large script doesn't block the main thread for a whole split
   * (spec 03 §12). Until it finishes, the index describes `doc`; `sync` finishes it first when called.
   */
  startBuild(doc: Text): void {
    this.doc = doc;
    this.list = [];
    this.build = { doc, text: doc.toString(), position: 0, list: [] };
  }

  /** Splits chunks until `budgetMs` has passed (at least one). Returns whether the build has finished. */
  buildStep(budgetMs: number): boolean {
    const build = this.build;
    if (!build) return true;
    const deadline = performance.now() + budgetMs;
    do {
      const { text, position } = build;
      let size = this.buildChunk;
      for (;;) {
        const limit = position + size;
        const to = limit >= text.length ? text.length : text.lastIndexOf(';', limit - 1) + 1;
        if (to > position) {
          const slice = text.slice(position, to);
          const ranges = splitStatements(slice, this.dialect);
          if (to === text.length || endsCleanly(slice, ranges)) {
            build.list.push(...toPieces(slice, ranges, position));
            build.position = to;
            break;
          }
        }
        size *= 2;
      }
    } while (build.position < build.text.length && performance.now() < deadline);
    if (build.position < build.text.length) return false;
    this.list = build.list;
    this.build = null;
    return true;
  }

  setDialect(dialect: SqlDialect): void {
    if (dialect === this.dialect) return;
    this.dialect = dialect;
    this.doc = null;
    this.build = null;
  }

  pieces(): readonly Piece[] {
    return this.list;
  }

  /** Brings the index up to `doc`. `changes` turn the last synced document into `doc` (null = unknown). */
  sync(doc: Text, changes: ChangeSet | null): void {
    while (this.build) this.buildStep(Infinity);
    if (doc === this.doc) return;
    const previous = this.doc;
    this.doc = doc;
    if (!previous || !changes || changes.length !== previous.length || doc.length < this.incrementalFrom) {
      const text = doc.toString();
      this.list = toPieces(text, splitStatements(text, this.dialect), 0);
      return;
    }
    let oldFrom = Infinity;
    let oldTo = -1;
    changes.iterChangedRanges((fromA, toA) => {
      oldFrom = Math.min(oldFrom, fromA);
      oldTo = Math.max(oldTo, toA);
    });
    if (oldTo < 0) return;
    this.resplit(doc, oldFrom, oldTo, doc.length - previous.length);
  }

  private resplit(doc: Text, oldFrom: number, oldTo: number, delta: number): void {
    const list = this.list;
    // The last statement whose delimiter ends at or before the edit: splitting restarts cleanly after it.
    let before = -1;
    while (before + 1 < list.length && (list[before + 1]?.delimiterEnd ?? Infinity) <= oldFrom) before++;
    if (before >= 0 && !hasDelimiter(list[before] as Piece)) before--;
    const from = before >= 0 ? (list[before] as Piece).delimiterEnd : 0;
    // The first statement entirely after the edit: its delimiter is the first candidate end of the re-split.
    let after = before + 1;
    while (after < list.length && (list[after] as Piece).start < oldTo) after++;
    let step = 1;
    for (;;) {
      const candidate = list[after];
      const toOld = candidate && hasDelimiter(candidate) ? candidate.delimiterEnd : null;
      const to = toOld === null ? doc.length : toOld + delta;
      const text = doc.sliceString(from, to);
      const ranges = splitStatements(text, this.dialect);
      if (toOld === null || endsCleanly(text, ranges)) {
        const tail = toOld === null ? [] : list.slice(after + 1);
        this.list = [
          ...list.slice(0, before + 1),
          ...toPieces(text, ranges, from),
          ...tail.map((piece) => ({
            start: piece.start + delta,
            end: piece.end + delta,
            delimiterEnd: piece.delimiterEnd + delta,
          })),
        ];
        return;
      }
      after += step;
      step *= 2;
    }
  }

  /** sql-tools' `statementAt`, run on the few statements around `offset` instead of the whole document. */
  statementAt(doc: Text, offset: number): StatementRange | null {
    const list = this.list;
    let low = 0;
    let high = list.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if ((list[mid] as Piece).delimiterEnd < offset) low = mid + 1;
      else high = mid;
    }
    const first = list[low - 2];
    const last = list[low + 1];
    const from = first ? first.delimiterEnd : 0;
    const to = last && hasDelimiter(last) ? last.delimiterEnd : doc.length;
    const found = statementAt(doc.sliceString(from, to), offset - from, this.dialect);
    return found && { start: found.start + from, end: found.end + from, text: found.text };
  }
}

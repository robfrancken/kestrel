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
  /** Where the next step starts: right after a delimiter, so splitting restarts cleanly there. */
  position: number;
  /** The statements before `position`. */
  list: Piece[];
  /** No clean boundary within a bounded slice after `position`: only a long step (`finish`) gets further. */
  stalled: boolean;
}

/** How far before and after the cursor `statementAtNow` reads when the build hasn't reached it yet. */
const APPROXIMATE_WINDOW = 64_000;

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

  /** Whether a stepped build (`startBuild`, or an edit that changed the rest of the document) is running. */
  get building(): boolean {
    return this.build !== null;
  }

  /** Whether `doc` is large enough to build in steps instead of at once. */
  isLarge(doc: Text): boolean {
    return doc.length >= this.incrementalFrom;
  }

  /**
   * Indexes `doc` in steps (`buildStep`) from `position`, keeping `keep` (the statements before it), so a large
   * script doesn't block the main thread for a whole split (spec 03 §12). `sync` keeps it running across edits;
   * `finish` completes it at once.
   */
  startBuild(doc: Text, keep: Piece[] = [], position = 0): void {
    this.doc = doc;
    this.list = [];
    this.build = { doc, position, list: keep, stalled: false };
  }

  /** Whether the running build has stalled (see `buildStep`). */
  get stalled(): boolean {
    return this.build?.stalled ?? false;
  }

  /**
   * Splits chunks until `budgetMs` has passed (at least one). Returns whether the build has finished.
   *
   * A chunk ends at a `;` that is still a delimiter once split. After an unclosed quote there may be none for the
   * rest of the document (each later quote flips what is inside a string), and sql-tools can't resume a split
   * mid-string, so finding the next boundary means splitting everything after it. Unless `long` is set, a step
   * gives up past a few chunks and marks the build stalled; the caller runs the long step when the user pauses.
   */
  buildStep(budgetMs: number, long = false): boolean {
    const build = this.build;
    if (!build) return true;
    if (build.stalled && !long) return false;
    const { doc } = build;
    const deadline = performance.now() + budgetMs;
    do {
      const { position } = build;
      let size = this.buildChunk;
      for (;;) {
        const limit = Math.min(doc.length, position + size);
        const chunk = doc.sliceString(position, limit);
        const to = limit === doc.length ? limit : position + chunk.lastIndexOf(';') + 1;
        if (to > position) {
          const slice = to === limit ? chunk : chunk.slice(0, to - position);
          const ranges = splitStatements(slice, this.dialect);
          if (to === doc.length || endsCleanly(slice, ranges)) {
            build.list.push(...toPieces(slice, ranges, position));
            build.position = to;
            break;
          }
        }
        if (!long && size >= this.buildChunk * 2) {
          build.stalled = true;
          return false;
        }
        size *= 2;
      }
    } while (build.position < doc.length && performance.now() < deadline);
    build.stalled = false;
    if (build.position < doc.length) return false;
    this.list = build.list;
    this.build = null;
    return true;
  }

  /** Completes a running build now. */
  finish(): void {
    while (this.build) this.buildStep(Infinity, true);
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
    if (doc === this.doc) return;
    const previous = this.doc;
    const known = !!previous && !!changes && changes.length === previous.length;
    if (this.build) {
      if (known && changes) this.restartBuild(doc, changes);
      else this.startBuild(doc);
      return;
    }
    this.doc = doc;
    if (!known || !changes || !previous || doc.length < this.incrementalFrom) {
      const text = doc.toString();
      this.list = toPieces(text, splitStatements(text, this.dialect), 0);
      return;
    }
    const range = changedRange(changes);
    if (range) this.resplit(doc, range.from, range.to, doc.length - previous.length);
  }

  /** An edit during a build: keep what was built before it and carry on from there, without splitting now. */
  private restartBuild(doc: Text, changes: ChangeSet): void {
    const build = this.build as Build;
    const range = changedRange(changes);
    this.doc = doc;
    build.doc = doc;
    build.stalled = false;
    if (!range || range.from >= build.position) return;
    let keep = build.list.length;
    while (keep > 0 && (build.list[keep - 1] as Piece).delimiterEnd > range.from) keep--;
    build.list.length = keep;
    build.position = build.list[keep - 1]?.delimiterEnd ?? 0;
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
      // An edit that changes everything after it (an unclosed quote near the top of a large script): re-split the
      // rest in steps instead of in one long task.
      if (to - from > this.buildChunk * 2) {
        this.startBuild(doc, list.slice(0, before + 1), from);
        return;
      }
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
    this.finish();
    return windowedStatementAt(this.list, doc, offset, doc.length, this.dialect);
  }

  /**
   * Like `statementAt`, but without finishing a running build: exact where the build has got to, otherwise read
   * from the build's position (or a window before `offset`) to a window after it. For autocomplete, which must not
   * block typing; run events use `statementAt`.
   */
  statementAtNow(doc: Text, offset: number): StatementRange | null {
    const build = this.build;
    if (!build) return this.statementAt(doc, offset);
    if (offset < build.position) {
      return windowedStatementAt(build.list, doc, offset, build.position, this.dialect);
    }
    const from =
      offset - build.position > APPROXIMATE_WINDOW
        ? doc.lineAt(offset - APPROXIMATE_WINDOW).from
        : build.position;
    const to = Math.min(doc.length, offset + APPROXIMATE_WINDOW);
    const found = statementAt(doc.sliceString(from, to), offset - from, this.dialect);
    return found && { start: found.start + from, end: found.end + from, text: found.text };
  }
}

/** The whole span the changes touch, in the old document's positions. */
function changedRange(changes: ChangeSet): { from: number; to: number } | null {
  let from = Infinity;
  let to = -1;
  changes.iterChangedRanges((fromA, toA) => {
    from = Math.min(from, fromA);
    to = Math.max(to, toA);
  });
  return to < 0 ? null : { from, to };
}

/** `statementAt` over the statements of `list` around `offset`; `end` is where `list` stops describing `doc`. */
function windowedStatementAt(
  list: readonly Piece[],
  doc: Text,
  offset: number,
  end: number,
  dialect: SqlDialect,
): StatementRange | null {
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
  const to = last && hasDelimiter(last) ? last.delimiterEnd : end;
  const found = statementAt(doc.sliceString(from, to), offset - from, dialect);
  return found && { start: found.start + from, end: found.end + from, text: found.text };
}

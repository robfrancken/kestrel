import { describe, expect, it } from 'vitest';

import { createStatementStream, splitStatements } from '../src/index';
import type { SqlDialect, StatementRange } from '../src/types';
import { corpusFiles, loadCorpus } from './corpus';

// WP 1.4 acceptance criterion 4: streaming and one-shot splits are identical for every corpus input, whatever the
// chunk boundaries, including boundaries inside tokens, quotes, comments and delimiters.

/** A small seeded PRNG (mulberry32), so a failure names a seed that reproduces it. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function streamed(sql: string, dialect: SqlDialect, cuts: number[]): StatementRange[] {
  const stream = createStatementStream(dialect);
  const out: StatementRange[] = [];
  let from = 0;
  for (const cut of [...cuts, sql.length]) {
    out.push(...stream.push(sql.slice(from, cut)));
    from = cut;
  }
  out.push(...stream.end());
  return out;
}

/** Sorted cut positions: chunk sizes drawn from 1 byte up to `max`. */
function randomCuts(length: number, next: () => number, max: number): number[] {
  const cuts: number[] = [];
  let at = 0;
  for (;;) {
    at += 1 + Math.floor(next() * max);
    if (at >= length) return cuts;
    cuts.push(at);
  }
}

describe('createStatementStream equals splitStatements', () => {
  for (const file of corpusFiles()) {
    it(`${file.id}, random chunks`, () => {
      const expected = splitStatements(file.sql, file.dialect);
      for (let seed = 1; seed <= 40; seed++) {
        const next = random(seed);
        const max = [1, 2, 3, 7, 16, 64, 512][seed % 7] ?? 1;
        expect(
          streamed(file.sql, file.dialect, randomCuts(file.sql.length, next, max)),
          `seed ${seed}`,
        ).toEqual(expected);
      }
    });

    it(`${file.id}, one-byte chunks`, () => {
      const cuts = Array.from({ length: file.sql.length - 1 }, (_, i) => i + 1);
      expect(streamed(file.sql, file.dialect, cuts)).toEqual(splitStatements(file.sql, file.dialect));
    });
  }

  it('every case, cut in two at every position', () => {
    for (const item of loadCorpus().filter((entry) => entry.id.includes(' › '))) {
      const expected = splitStatements(item.sql, item.dialect);
      for (let cut = 0; cut <= item.sql.length; cut++) {
        expect(streamed(item.sql, item.dialect, [cut]), `${item.id} at ${cut}`).toEqual(expected);
      }
    }
  });

  it('keeps a surrogate pair together across chunks', () => {
    const sql = "SELECT '😀;' AS a; SELECT 😀b; SELECT 2";
    const expected = splitStatements(sql, 'postgres');
    for (let cut = 0; cut <= sql.length; cut++) {
      expect(streamed(sql, 'postgres', [cut]), `at ${cut}`).toEqual(expected);
    }
  });
});

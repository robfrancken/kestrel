import { describe, expect, it } from 'vitest';

import { classify, splitStatements, statementAt } from '../src/index';
import { fullClassification, loadCorpus, probeOffset, type CorpusCase } from './corpus';

// Runs every corpus case (test/corpus/README.md) through the splitter, `statementAt` and the classifier.

const corpus = loadCorpus();

function check(item: CorpusCase): void {
  const ranges = splitStatements(item.sql, item.dialect);
  expect(
    ranges.map((range) => range.text),
    'statements',
  ).toEqual(item.statements.map((statement) => statement.text));
  if (item.statements.every((statement) => statement.start !== undefined)) {
    expect(ranges, 'ranges').toEqual(item.statements);
  }

  // Ranges are exact slices, in order, without surrounding whitespace, and statementAt finds each from inside.
  let previousEnd = 0;
  for (const range of ranges) {
    expect(range.text).toBe(item.sql.slice(range.start, range.end));
    expect(range.text).toBe(range.text.trim());
    expect(range.start).toBeGreaterThanOrEqual(previousEnd);
    previousEnd = range.end;
    expect(statementAt(item.sql, range.end, item.dialect), `statementAt(${range.end})`).toEqual(range);
  }

  for (const probe of item.at ?? []) {
    const offset = probeOffset(item.sql, probe);
    expect(statementAt(item.sql, offset, item.dialect)?.text ?? null, `statementAt(${offset})`).toBe(
      probe.text,
    );
  }

  if (item.classify) {
    expect(ranges.map((range) => classify(range.text, item.dialect))).toEqual(
      item.classify.map(fullClassification),
    );
  }
}

describe('corpus', () => {
  // WP 1.4 acceptance criterion 2.
  it(`has at least 300 cases (${corpus.length})`, () => {
    expect(corpus.length).toBeGreaterThanOrEqual(300);
  });

  for (const item of corpus) {
    (item.knownFailure ? it.fails : it)(item.id, () => check(item));
  }
});

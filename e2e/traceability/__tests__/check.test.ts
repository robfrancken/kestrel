import { describe, expect, it } from 'vitest';

import { checkTraceability } from '../check.ts';
import { buildMatrix, formatMarkdown, renderMarkdown, type SpecTest } from '../generate.ts';
import type { Requirement } from '../extract-requirements.ts';

const requirements: Requirement[] = [
  { id: 'CONN-1', area: 'Connections', title: 'Saved connections', text: 'Saved connections.' },
  { id: 'SQL-7', area: 'SQL', title: 'Query history', text: 'Query history.' },
];

const spec = (ids: string[]): SpecTest => ({
  file: 'e2e/specs/x.spec.ts',
  line: 1,
  title: 't',
  ids,
  requires: [],
  fails: null,
  fixme: false,
  os: null,
});

describe('checkTraceability', () => {
  it('passes when every ID is covered and the committed matrix is current', () => {
    const matrix = buildMatrix({
      requirements,
      tests: [spec(['CONN-1', 'SQL-7'])],
      manual: [],
      perf: new Map(),
    });
    expect(checkTraceability(matrix, renderMarkdown(matrix))).toEqual([]);
  });

  it('passes over a later phase’s requirement that nothing covers yet', () => {
    const later: Requirement = {
      id: 'SITES-8',
      area: 'Sites',
      title: 'Run branch',
      text: 'run branch',
      phase: 2,
    };
    const matrix = buildMatrix({
      requirements: [...requirements, later],
      tests: [spec(['CONN-1', 'SQL-7'])],
      manual: [],
      perf: new Map(),
    });
    expect(matrix.planned).toEqual(['SITES-8']);
    expect(checkTraceability(matrix, renderMarkdown(matrix))).toEqual([]);
  });

  it('fails, naming the ID, when a tag is deleted', () => {
    const matrix = buildMatrix({ requirements, tests: [spec(['CONN-1'])], manual: [], perf: new Map() });
    const errors = checkTraceability(matrix, renderMarkdown(matrix));
    expect(errors).toEqual([expect.stringMatching(/SQL-7.*no spec, manual check or benchmark/)]);
  });

  it('fails when the committed matrix is stale', () => {
    const before = buildMatrix({
      requirements,
      tests: [spec(['CONN-1', 'SQL-7'])],
      manual: [],
      perf: new Map(),
    });
    const after = buildMatrix({
      requirements,
      tests: [spec(['CONN-1', 'SQL-7']), spec(['SQL-7'])],
      manual: [],
      perf: new Map(),
    });
    expect(checkTraceability(after, renderMarkdown(before))).toEqual([
      expect.stringMatching(/TRACEABILITY\.md is out of date.*pnpm e2e:trace/),
    ]);
  });

  it('fails when the matrix was never generated', () => {
    const matrix = buildMatrix({
      requirements,
      tests: [spec(['CONN-1', 'SQL-7'])],
      manual: [],
      perf: new Map(),
    });
    expect(checkTraceability(matrix, null)).toEqual([expect.stringMatching(/TRACEABILITY\.md is missing/)]);
  });

  it('fails on a tag that names no requirement', () => {
    const matrix = buildMatrix({
      requirements,
      tests: [spec(['CONN-1', 'SQL-7', 'SQL-77'])],
      manual: [],
      perf: new Map(),
    });
    expect(checkTraceability(matrix, renderMarkdown(matrix))).toEqual([
      expect.stringMatching(/SQL-77.*not a requirement/),
    ]);
  });

  it('counts a manual check as coverage', () => {
    const matrix = buildMatrix({
      requirements,
      tests: [spec(['CONN-1'])],
      manual: [
        { id: 'SQL-7', title: 'x', steps: ['a'], verified: '2026-10-12', version: '0.1.0', os: ['macOS'] },
      ],
      perf: new Map(),
    });
    expect(checkTraceability(matrix, renderMarkdown(matrix))).toEqual([]);
  });
});

describe('formatMarkdown', () => {
  it('writes what Prettier would, so format:check accepts the generated file', async () => {
    const matrix = buildMatrix({
      requirements,
      tests: [spec(['CONN-1', 'SQL-7'])],
      manual: [],
      perf: new Map(),
    });
    const formatted = await formatMarkdown(renderMarkdown(matrix));
    expect(formatted).toContain(
      '| CONN-1 | Saved connections | `x.spec.ts` (1) | macOS, Windows, Linux |              |',
    );
    expect(checkTraceability(matrix, formatted, formatted)).toEqual([]);
  });
});

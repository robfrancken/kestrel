import { describe, expect, it } from 'vitest';

import { layoutKey, parsePositions, positionsValue } from '../composables/positions';
import { DIAGRAM_MAX_TABLES } from '../types';

// Saved positions (WP 5.8 plan §2.6): the tables the user moved, per scope, in uiState. What comes back from the store
// is checked: anything malformed is ignored, never thrown, and the entries are bounded.

describe('layoutKey', () => {
  it('names the connection and the scope', () => {
    expect(layoutKey('c1', 'shop', 'app')).toBe('erDiagram.layout:c1:shop.app');
    expect(layoutKey('c1', 'main', null)).toBe('erDiagram.layout:c1:main.');
    expect(layoutKey('c1', null, null)).toBe('erDiagram.layout:c1:.');
  });
});

describe('parsePositions', () => {
  it('reads version 1 into a map of finite numbers', () => {
    const positions = parsePositions({ version: 1, positions: { a: [10, 20], b: [-5, 0.5] } });
    expect([...positions]).toEqual([
      ['a', { x: 10, y: 20 }],
      ['b', { x: -5, y: 0.5 }],
    ]);
  });

  it('ignores anything else, entry by entry or whole', () => {
    for (const value of [
      null,
      undefined,
      'x',
      42,
      [],
      { version: 2, positions: { a: [1, 2] } },
      { version: 1 },
    ])
      expect(parsePositions(value).size).toBe(0);
    const mixed = parsePositions({
      version: 1,
      positions: {
        ok: [1, 2],
        text: ['1', 2],
        short: [1],
        inf: [Infinity, 1],
        nan: [NaN, 1],
        obj: { x: 1, y: 2 },
      },
    });
    expect([...mixed.keys()]).toEqual(['ok']);
  });

  it('never treats a key as anything but a key', () => {
    const value = JSON.parse('{"version":1,"positions":{"__proto__":[1,2],"constructor":[3,4]}}') as unknown;
    const positions = parsePositions(value);
    expect(positions.get('__proto__')).toEqual({ x: 1, y: 2 });
    expect(positions.get('constructor')).toEqual({ x: 3, y: 4 });
    expect(({} as Record<string, unknown>)['x']).toBeUndefined();
  });

  it('reads at most DIAGRAM_MAX_TABLES entries', () => {
    const many = Object.fromEntries(
      Array.from({ length: DIAGRAM_MAX_TABLES + 50 }, (_, i) => [`t${i}`, [i, i]]),
    );
    expect(parsePositions({ version: 1, positions: many }).size).toBe(DIAGRAM_MAX_TABLES);
  });
});

describe('positionsValue', () => {
  it('keeps only the tables still in the diagram, rounded to whole pixels', () => {
    const positions = new Map([
      ['a', { x: 10.4, y: 20.6 }],
      ['gone', { x: 1, y: 1 }],
    ]);
    expect(positionsValue(positions, new Set(['a', 'b']))).toEqual({
      version: 1,
      positions: { a: [10, 21] },
    });
  });

  it('round-trips through parsePositions', () => {
    const positions = new Map([['["shop","app","orders"]', { x: 3, y: 4 }]]);
    const value = positionsValue(positions, new Set(positions.keys()));
    expect(parsePositions(JSON.parse(JSON.stringify(value)))).toEqual(positions);
  });
});

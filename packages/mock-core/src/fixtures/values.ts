import type { CellValue } from '@freetable/contracts';

import { between, hashString, pick, seededRng, uuidv7, type Rng } from '../runtime/random';

// Value generators for fixture rows. Each takes the row index and a generator seeded per table, so the same table
// always has the same rows.

export type Gen = (row: number, rng: Rng) => CellValue;

const DAY = 86_400_000;
const EPOCH = Date.UTC(2025, 0, 1);
const pad = (n: number): string => String(n).padStart(2, '0');

export const FIRST = [
  'Ada',
  'Linus',
  'Grace',
  'Alan',
  'Margaret',
  'Dennis',
  'Barbara',
  'Ken',
  'Frances',
  'Edsger',
];
export const LAST = [
  'Lovelace',
  'Torvalds',
  'Hopper',
  'Turing',
  'Hamilton',
  'Ritchie',
  'Liskov',
  'Thompson',
  'Allen',
];
export const WORDS = [
  'oak',
  'linen',
  'copper',
  'river',
  'amber',
  'slate',
  'cedar',
  'harbor',
  'maple',
  'quartz',
];

export const seq: Gen = (row) => row + 1;
export const int =
  (min: number, max: number): Gen =>
  (_row, rng) =>
    between(rng, min, max);
export const ref =
  (count: number): Gen =>
  (_row, rng) =>
    between(rng, 1, count);
export const oneOf =
  (items: readonly CellValue[]): Gen =>
  (_row, rng) =>
    pick(rng, items);
export const bool =
  (pTrue = 0.5): Gen =>
  (_row, rng) =>
    rng() < pTrue;
export const nullable =
  (pNull: number, gen: Gen): Gen =>
  (row, rng) =>
    rng() < pNull ? null : gen(row, rng);
export const decimal =
  (min: number, max: number, scale = 2): Gen =>
  (_row, rng) => ({ $t: 'decimal', v: (min + rng() * (max - min)).toFixed(scale) });
export const real =
  (min: number, max: number): Gen =>
  (_row, rng) =>
    Math.round((min + rng() * (max - min)) * 1000) / 1000;
export const name: Gen = (_row, rng) => `${pick(rng, FIRST)} ${pick(rng, LAST)}`;
export const email =
  (domain = 'example.com'): Gen =>
  (row, rng) =>
    `${pick(rng, FIRST).toLowerCase()}.${row + 1}@${domain}`;
export const words =
  (count: number): Gen =>
  (_row, rng) =>
    Array.from({ length: count }, () => pick(rng, WORDS)).join(' ');

function isoAt(time: number): { date: string; time: string } {
  const d = new Date(time);
  return {
    date: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`,
    time: `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`,
  };
}

/** A moment within `days` days of 2025-01-01. */
const moment = (rng: Rng, days: number): number => EPOCH + Math.floor(rng() * days * DAY);

export const date =
  (days = 640): Gen =>
  (_row, rng) => ({ $t: 'date', v: isoAt(moment(rng, days)).date });
export const timestamp =
  (tz: boolean, days = 640): Gen =>
  (_row, rng) => {
    const at = isoAt(moment(rng, days));
    return { $t: 'timestamp', v: `${at.date} ${at.time}${tz ? '+00' : ''}`, tz };
  };
export const time: Gen = (_row, rng) => ({
  $t: 'time',
  v: `${pad(between(rng, 6, 22))}:${pick(rng, ['00', '15', '30', '45'])}:00`,
});
export const interval: Gen = (_row, rng) => ({
  $t: 'interval',
  v: `${between(rng, 0, 5)} days ${pad(between(rng, 0, 23))}:00:00`,
});
/** The UUID of row `row` in `namespace`: the same everywhere, so foreign keys can point at it. */
export const uuidOf = (namespace: string, row: number): string =>
  uuidv7(EPOCH + row * 1000, seededRng(hashString(`${namespace}:${row}`)));
export const uuid =
  (namespace: string): Gen =>
  (row) =>
    uuidOf(namespace, row);
export const json =
  (build: (row: number, rng: Rng) => unknown): Gen =>
  (row, rng) => ({ $t: 'json', v: JSON.stringify(build(row, rng)) });
export const array =
  (items: readonly string[], max = 3): Gen =>
  (_row, rng) => ({ $t: 'array', v: Array.from({ length: between(rng, 0, max) }, () => pick(rng, items)) });
export const binary =
  (size: number): Gen =>
  (_row, rng) => {
    let hex = '';
    for (let i = 0; i < Math.min(size, 64); i++) hex += between(rng, 0, 255).toString(16).padStart(2, '0');
    return { $t: 'binary', size, hex };
  };
export const bigint: Gen = (row) => ({ $t: 'bigint', v: String(9_007_199_254_740_993n + BigInt(row)) });
export const point: Gen = (_row, rng) => ({
  $t: 'other',
  v: `(${(rng() * 360 - 180).toFixed(4)},${(rng() * 180 - 90).toFixed(4)})`,
  typeName: 'point',
});

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { CellValue } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import {
  DRIVER_NOTIFICATIONS,
  HOST_NOTIFICATIONS,
  JsonRpcNotificationSchema,
  JsonRpcRequestSchema,
  JsonRpcResponseSchema,
  PROTOCOL_METHODS,
  parseRows,
} from '#driver-api/protocol';

// External driver protocol 1.0 (WP 5.1 §3.3): each message's schema, its example in examples/, and the hand-written
// row validator.

const EXAMPLES = join(import.meta.dirname, 'examples');
const example = (name: string): { params: unknown; result?: unknown } =>
  JSON.parse(readFileSync(join(EXAMPLES, `${name}.json`), 'utf8')) as { params: unknown; result?: unknown };

describe('protocol messages', () => {
  it('has an example of every method and notification, and nothing else', () => {
    const names = [
      ...Object.keys(PROTOCOL_METHODS),
      ...Object.keys(DRIVER_NOTIFICATIONS),
      ...Object.keys(HOST_NOTIFICATIONS),
      'manifest',
    ].sort();
    const files = readdirSync(EXAMPLES)
      .map((file) => file.replace(/\.json$/, ''))
      .sort();
    expect(files).toEqual(names);
  });

  it.each(Object.entries(PROTOCOL_METHODS))('parses the example of %s', (method, schemas) => {
    const { params, result } = example(method);
    expect(schemas.params.safeParse(params).error).toBeUndefined();
    expect(schemas.result.safeParse(result).error).toBeUndefined();
    expect(JsonRpcRequestSchema.safeParse({ jsonrpc: '2.0', id: 1, method, params }).success).toBe(true);
    expect(JsonRpcResponseSchema.safeParse({ jsonrpc: '2.0', id: 1, result }).success).toBe(true);
  });

  it.each([...Object.entries(DRIVER_NOTIFICATIONS), ...Object.entries(HOST_NOTIFICATIONS)])(
    'parses the example of the notification %s',
    (method, schema) => {
      const { params } = example(method);
      expect(schema.safeParse(params).error).toBeUndefined();
      expect(JsonRpcNotificationSchema.safeParse({ jsonrpc: '2.0', method, params }).success).toBe(true);
    },
  );

  it('refuses a message that is not JSON-RPC 2.0', () => {
    expect(JsonRpcRequestSchema.safeParse({ id: 1, method: 'shutdown', params: {} }).success).toBe(false);
    expect(
      JsonRpcRequestSchema.safeParse({ jsonrpc: '1.0', id: 1, method: 'shutdown', params: {} }).success,
    ).toBe(false);
    expect(JsonRpcResponseSchema.safeParse({ jsonrpc: '2.0', id: 1 }).success).toBe(false);
    expect(
      JsonRpcResponseSchema.safeParse({ jsonrpc: '2.0', id: 1, result: {}, error: { code: 1, message: 'x' } })
        .success,
    ).toBe(false);
  });

  it('refuses a session whose capabilities declare securityDdl or name backup programs', () => {
    const { result } = example('session.open') as { result: { capabilities: Record<string, unknown> } };
    const open = PROTOCOL_METHODS['session.open'].result;
    const withFeature = { ...result, capabilities: { ...result.capabilities, features: ['securityDdl'] } };
    expect(open.safeParse(withFeature).success).toBe(false);
    const backup = { kind: 'external', dump: ['sh'], restore: ['sh'] };
    expect(open.safeParse({ ...result, capabilities: { ...result.capabilities, backup } }).success).toBe(
      false,
    );
  });

  it('takes only driver session ids of at most 64 safe characters', () => {
    const close = PROTOCOL_METHODS['session.close'].params;
    expect(close.safeParse({ sessionId: 's-1_A' }).success).toBe(true);
    expect(close.safeParse({ sessionId: 'a b' }).success).toBe(false);
    expect(close.safeParse({ sessionId: 'x'.repeat(65) }).success).toBe(false);
  });
});

describe('parseRows', () => {
  const tagged: CellValue[] = [
    { $t: 'bigint', v: '9007199254740993' },
    { $t: 'decimal', v: '1.50' },
    { $t: 'date', v: '2026-10-29' },
    { $t: 'time', v: '13:45:00' },
    { $t: 'timestamp', v: '2026-10-29 13:45:00', tz: true },
    { $t: 'interval', v: '1 day' },
    { $t: 'json', v: '{"a":1}' },
    { $t: 'binary', size: 3, hex: 'abcdef' },
    { $t: 'bytes', base64: 'q83v' },
    { $t: 'array', v: [1, 'a', null, { $t: 'array', v: [true] }] },
    { $t: 'other', v: 'POINT(1 2)', typeName: 'point' },
  ];

  it('keeps primitives and every tagged kind but large', () => {
    const rows = [[null, true, 1.5, 'text', ...tagged]];
    expect(parseRows(rows, 4 + tagged.length)).toEqual(rows);
    expect(parseRows([], 3)).toEqual([]);
  });

  it.each<[string, unknown, number]>([
    ['a row one cell short', [[1, 2]], 3],
    ['a large value', [[{ $t: 'large', kind: 'text', size: 300_000, preview: 'x' }]], 1],
    ['a tagged value with an extra key', [[{ $t: 'bigint', v: '1', x: 1 }]], 1],
    ['a tagged value missing a key', [[{ $t: 'timestamp', v: '2026-10-29' }]], 1],
    ['a tagged value of the wrong type', [[{ $t: 'binary', size: '3', hex: 'ab' }]], 1],
    ['hex with a character outside 0-9a-f', [[{ $t: 'binary', size: 1, hex: 'zz' }]], 1],
    ['base64 with a character outside its alphabet', [[{ $t: 'bytes', base64: 'q8 3v!' }]], 1],
    ['an unknown tag', [[{ $t: 'blob', v: 'x' }]], 1],
    ['an untagged object', [[{ v: 'x' }]], 1],
    ['a bare array', [[[1, 2]]], 1],
    ['NaN', [[Number.NaN]], 1],
    ['Infinity', [[Number.POSITIVE_INFINITY]], 1],
    ['a row that is not an array', [{ 0: 1 }], 1],
    ['rows that are not an array', { rows: [] }, 1],
  ])('refuses %s', (_name, rows, columns) => {
    expect(parseRows(rows, columns)).toBeNull();
  });

  it('refuses arrays nested more than 8 deep', () => {
    const nest = (depth: number): CellValue => (depth === 0 ? 1 : { $t: 'array', v: [nest(depth - 1)] });
    expect(parseRows([[nest(8)]], 1)).not.toBeNull();
    expect(parseRows([[nest(9)]], 1)).toBeNull();
  });

  it('never throws on random values', () => {
    let seed = 0x5eed;
    const random = (): number => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)] as T;
    const value = (depth: number): unknown => {
      const kind = Math.floor(random() * (depth > 4 ? 6 : 9));
      switch (kind) {
        case 0:
          return null;
        case 1:
          return random() < 0.5;
        case 2:
          return pick([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 60]);
        case 3:
          return pick(['', 'x', '$t', 'large']);
        case 4:
          return undefined;
        case 5:
          return pick([Symbol('s'), () => 1, 10n]);
        case 6:
          return Array.from({ length: Math.floor(random() * 4) }, () => value(depth + 1));
        case 7: {
          const out: Record<string, unknown> = {
            $t: pick(['bigint', 'array', 'large', 'timestamp', 'binary', 7]),
          };
          for (const key of ['v', 'tz', 'size', 'hex', 'kind', 'x'])
            if (random() < 0.4) out[key] = value(depth + 1);
          return out;
        }
        default:
          return Object.create(null) as unknown;
      }
    };
    for (let i = 0; i < 1000; i++) {
      const columns = Math.floor(random() * 4);
      // Mostly row-shaped, so the cells themselves get checked.
      const rows =
        random() < 0.9
          ? Array.from({ length: 1 + Math.floor(random() * 3) }, () =>
              Array.from({ length: columns }, () => value(1)),
            )
          : value(0);
      expect(() => parseRows(rows, columns)).not.toThrow();
    }
  });
});

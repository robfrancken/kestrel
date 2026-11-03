import type { ObjectRef } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { pickExact } from '../composables/pick';
import { qualifiedName } from '../composables/labels';

// Review of #571: a name the user types can match objects in several schemas (schema.search covers the connection),
// or differ only in case. The pick prefers an exact-case match, then the current schema and database, and never
// picks between two that are still left.

const ref = (schema: string | null, name: string, database: string | null = 'shop'): ObjectRef => ({
  connectionId: 'c',
  database,
  schema,
  name,
  kind: 'table',
});
const here = { database: 'shop', schema: 'public' };

describe('pickExact', () => {
  it('takes the only exact match, ignoring case', () => {
    expect(pickExact([ref('public', 'Orders'), ref('public', 'order_items')], 'orders', here)).toEqual({
      ref: ref('public', 'Orders'),
    });
  });

  it('finds nothing when no name matches exactly', () => {
    expect(pickExact([ref('public', 'order_items')], 'orders', here)).toEqual({ ambiguous: [] });
  });

  it('prefers the match in the current schema over one in another schema', () => {
    const refs = [ref('archive', 'orders'), ref('public', 'orders')];
    expect(pickExact(refs, 'orders', here)).toEqual({ ref: ref('public', 'orders') });
  });

  it('prefers the exact-case match over one that differs only in case', () => {
    const refs = [ref('public', 'Orders'), ref('public', 'orders')];
    expect(pickExact(refs, 'Orders', here)).toEqual({ ref: ref('public', 'Orders') });
  });

  it('never picks between two schemas when neither is the current one', () => {
    const refs = [ref('archive', 'orders'), ref('sales', 'orders')];
    expect(pickExact(refs, 'orders', here)).toEqual({ ambiguous: refs });
  });

  it('never picks between two case variants when the typed name matches neither exactly', () => {
    const refs = [ref('public', 'Orders'), ref('public', 'orders')];
    expect(pickExact(refs, 'ORDERS', here)).toEqual({ ambiguous: refs });
  });
});

describe('qualifiedName', () => {
  it('puts the schema, else the database, before the name', () => {
    expect(qualifiedName(ref('archive', 'orders'))).toBe('archive.orders');
    expect(qualifiedName(ref(null, 'orders', 'shop'))).toBe('shop.orders');
    expect(qualifiedName({ ...ref(null, 'shop', null), kind: 'database' })).toBe('shop');
  });
});

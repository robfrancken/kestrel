import { describe, expect, it } from 'vitest';

import { buildModel, tableKey } from '../model/model';
import { nearest, relations } from '../view/navigation';
import { POSTGRES_SCOPE, postgresShop } from './fixtures';

// Moving between tables from the keyboard (WP 5.8 plan §2.7): an arrow goes to the nearest table that way, and Alt+→
// and Alt+← go through the focused table's relations, its keys out first.

const at = (x: number, y: number) => ({ x, y, width: 100, height: 60 });
const boxes = new Map([
  ['centre', at(500, 500)],
  ['right', at(800, 520)],
  ['farRight', at(1200, 500)],
  ['up', at(510, 200)],
  ['upRight', at(700, 380)],
  ['left', at(100, 500)],
]);

describe('nearest', () => {
  it('goes to the closest table inside the cone of the arrow', () => {
    expect(nearest(boxes, 'centre', 'right')).toBe('right');
    expect(nearest(boxes, 'centre', 'up')).toBe('up');
    expect(nearest(boxes, 'centre', 'left')).toBe('left');
    expect(nearest(boxes, 'right', 'right')).toBe('farRight');
  });

  it('stays put when nothing lies that way', () => {
    expect(nearest(boxes, 'farRight', 'right')).toBeNull();
    expect(nearest(boxes, 'centre', 'down')).toBeNull();
    expect(nearest(boxes, 'missing', 'down')).toBeNull();
  });
});

describe('relations', () => {
  const model = buildModel(postgresShop, POSTGRES_SCOPE, true);
  const key = (name: string, schema = 'public') => tableKey({ database: 'shop', schema, name });

  it('lists the keys out of a table first, then the keys into it, each with the table at the other end', () => {
    const out = relations(model, key('orders')).map((r) => [
      r.direction,
      (JSON.parse(r.other) as string[])[2],
      r.edge.name,
    ]);
    expect(out).toEqual([
      ['out', 'customers', 'orders_auditor_fk'],
      ['out', 'coupons', 'orders_coupon_fk'],
      ['out', 'customers', 'orders_customer_fk'],
    ]);
    const into = relations(model, key('customers')).map((r) => [
      r.direction,
      (JSON.parse(r.other) as string[])[2],
    ]);
    expect(into).toEqual([
      ['in', 'orders'],
      ['in', 'passports'],
      ['in', 'user_profiles'],
    ]);
  });

  it('lists a self-reference once', () => {
    expect(relations(model, key('categories'))).toHaveLength(1);
  });
});

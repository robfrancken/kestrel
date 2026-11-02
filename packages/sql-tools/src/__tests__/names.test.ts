import { describe, expect, it } from 'vitest';

import { isClosedIdentifier, quoteName, unquoteIdentifier } from '../index';

// Names as a statement writes them: quoted only when the dialect needs it (the editor's completion, WP 1.10 item 5),
// and read back without their quotes.

describe('quoteName', () => {
  it('leaves a name bare when the dialect can write it so', () => {
    expect(quoteName('orders', 'postgres')).toBe('orders');
    expect(quoteName('Orders', 'mysql')).toBe('Orders');
    expect(quoteName('Orders', 'mariadb')).toBe('Orders');
    expect(quoteName('order_items2', 'sqlite')).toBe('order_items2');
  });

  it('quotes a name that would fold, has other characters or is a reserved word', () => {
    expect(quoteName('Orders', 'postgres')).toBe('"Orders"');
    expect(quoteName('select', 'postgres')).toBe('"select"');
    expect(quoteName('order items', 'mysql')).toBe('`order items`');
    expect(quoteName('1st', 'sqlite')).toBe('"1st"');
    expect(quoteName('we"ird', 'postgres')).toBe('"we""ird"');
    expect(quoteName('group', 'mariadb')).toBe('`group`');
  });
});

describe('unquoteIdentifier', () => {
  it('drops the quotes and undoubles the quote inside', () => {
    expect(unquoteIdentifier('"a""b"')).toBe('a"b');
    expect(unquoteIdentifier('`Order ``Items`')).toBe('Order `Items');
    expect(unquoteIdentifier('[x]')).toBe('x');
    expect(unquoteIdentifier('[a]]b]')).toBe('a]b');
    expect(unquoteIdentifier('plain')).toBe('plain');
  });

  it('reads a name whose closing quote is still to come', () => {
    expect(unquoteIdentifier('"Ord')).toBe('Ord');
    expect(unquoteIdentifier('[Ord')).toBe('Ord');
  });
});

describe('isClosedIdentifier', () => {
  it('tells a closed quoted name from one still being typed', () => {
    expect(isClosedIdentifier('"a""b"')).toBe(true);
    expect(isClosedIdentifier('`x`')).toBe(true);
    expect(isClosedIdentifier('[x]')).toBe(true);
    expect(isClosedIdentifier('[x')).toBe(false);
    expect(isClosedIdentifier('[a]]b]')).toBe(true);
    expect(isClosedIdentifier('[a]]')).toBe(false);
    expect(isClosedIdentifier('"ab')).toBe(false);
    expect(isClosedIdentifier('"a""')).toBe(false);
  });
});

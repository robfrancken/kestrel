import { describe, expect, it } from 'vitest';

import { mermaidText } from '../export/mermaid';
import { buildModel } from '../model/model';
import { POSTGRES_SCOPE, postgresShop, structure } from './fixtures';

// The diagram as Mermaid text (WP 5.8 plan §2.8, ERD-3): every name cut down to [A-Za-z0-9_], so no server string can
// add a line, a directive or a comment. The golden file was checked by hand in a Mermaid renderer.

const NAME = '[A-Za-z_][A-Za-z0-9_]*';
/** The line shapes of Mermaid's erDiagram grammar this writer uses. */
const SHAPES = [
  /^erDiagram$/,
  new RegExp(`^    ${NAME} \\{$`),
  new RegExp(`^        ${NAME} ${NAME}( (PK|FK|UK)(, (PK|FK|UK))*)?$`),
  /^ {4}\}$/,
  new RegExp(`^    ${NAME}$`),
  new RegExp(`^    ${NAME} (\\|\\||\\|o)--(o\\{|o\\|) ${NAME} : ${NAME}$`),
];
const shaped = (text: string) =>
  text
    .trimEnd()
    .split('\n')
    .filter((line) => !SHAPES.some((shape) => shape.test(line)));

describe('mermaidText', () => {
  const shop = buildModel(postgresShop, POSTGRES_SCOPE, true);

  it('writes the schema as the golden file has it', async () => {
    await expect(mermaidText(shop)).toMatchFileSnapshot('golden/shop.mmd');
  });

  it('writes only the grammar’s line shapes', () => {
    expect(shaped(mermaidText(shop))).toEqual([]);
  });

  it('leaves stubs, and the keys to them, out', () => {
    const text = mermaidText(shop);
    expect(text).not.toContain('orders_auditor_fk');
    expect(text.match(/^ {4}customers \{$/gm)).toHaveLength(1);
  });

  it('marks one-to-one, optional and self-referencing keys with the right ends', () => {
    const text = mermaidText(shop);
    expect(text).toContain('    customers ||--o{ orders : orders_customer_fk');
    expect(text).toContain('    coupons |o--o{ orders : orders_coupon_fk');
    expect(text).toContain('    customers ||--o| user_profiles : user_profiles_user_fk');
    expect(text).toContain('    categories |o--o{ categories : categories_parent_fk');
  });

  it('cuts hostile names down to safe characters, so nothing can add a line or a directive', () => {
    const hostile = buildModel(
      [
        structure('a"b', { columns: ['x'] }),
        structure('line\nbreak', { columns: [{ name: '%%{init}%%', type: 'text\n} evil {' }] }),
        structure('{ }', { columns: ['--'] }),
        structure('<script>', { columns: ['1st'] }),
        structure('9lives', { columns: ['id'] }),
      ],
      POSTGRES_SCOPE,
      true,
    );
    const text = mermaidText(hostile);
    expect(shaped(text)).toEqual([]);
    expect(text).not.toMatch(/%%|["<>]/);
    expect(text).toContain('    t_9lives {');
    expect(text).toContain('        integer t_1st');
  });

  it('gives names that collide once cut a numbered suffix', () => {
    const colliding = buildModel(
      [structure('a-b', { columns: ['c-d', 'c_d'] }), structure('a_b', { columns: ['x'] })],
      POSTGRES_SCOPE,
      true,
    );
    const text = mermaidText(colliding);
    expect(text).toContain('    a_b {');
    expect(text).toContain('    a_b_2 {');
    expect(text).toContain('        integer c_d\n        integer c_d_2');
  });
});

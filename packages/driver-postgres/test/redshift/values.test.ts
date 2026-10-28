import { describe, expect, it, vi } from 'vitest';

import type { FieldInfo } from '#driver-postgres/columns';
import { redshiftProfile } from '#driver-postgres/profiles/redshift';
import { toCellValue } from '#driver-postgres/values';

// Redshift's result types (WP 5.6 plan §2.3, Task 5.3): a fixed table on top of the built-ins, since Redshift has no
// typcategory and no arrays for pg_type lookups. Nothing is asked of the server.

const lookup = { types: vi.fn(), attributes: vi.fn() };
const types = redshiftProfile.columnTypes(lookup);
const field = (dataTypeID: number, name = 'c'): FieldInfo => ({
  name,
  dataTypeID,
  tableID: 100100,
  columnID: 1,
});

describe('Redshift result types', () => {
  it('reads SUPER as JSON, VARBYTE as bytes from hex, and its spatial types as named text', () => {
    expect(toCellValue('{"a":1}', types.typeOf(4000))).toEqual({ $t: 'json', v: '{"a":1}' });
    expect(toCellValue('616263', types.typeOf(6551))).toEqual({
      $t: 'bytes',
      base64: Buffer.from('abc').toString('base64'),
    });
    expect(toCellValue('0101000000', types.typeOf(3000))).toEqual({
      $t: 'other',
      v: '0101000000',
      typeName: 'geometry',
    });
    expect(types.typeOf(3001).name).toBe('geography');
    expect(types.typeOf(2935).name).toBe('hllsketch');
    expect(toCellValue('1 year 2 mons', types.typeOf(1188))).toEqual({ $t: 'interval', v: '1 year 2 mons' });
    expect(types.typeOf(1190).kind).toBe('interval');
  });

  it('keeps Postgres’s built-ins, and names an unknown OID', () => {
    expect(types.typeOf(23)).toMatchObject({ name: 'int4', kind: 'number' });
    expect(types.typeOf(987654)).toMatchObject({ name: 'oid:987654', kind: 'other' });
  });

  it('describes a result’s columns without asking the server, and without a source or nullability', async () => {
    const { columns } = await types.describe([field(4000, 'payload'), field(23, 'id')], 'dev');
    expect(columns).toEqual([
      { name: 'payload', typeName: 'super', kind: 'json', nullable: null, source: null },
      { name: 'id', typeName: 'int4', kind: 'number', nullable: null, source: null },
    ]);
    expect(lookup.types).not.toHaveBeenCalled();
    expect(lookup.attributes).not.toHaveBeenCalled();
  });
});

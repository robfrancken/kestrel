import type { Dialect } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { ScriptBuilder } from '#core/diff/script-builder';
import { readableDialect, tableRef } from './models';

// The script builder awaits the dialect (WP 5.1 §5.3): an external driver builds structure statements remotely.

describe('ScriptBuilder', () => {
  it('awaits a dialect whose structure returns a promise', async () => {
    const base = readableDialect();
    const remote: Dialect = {
      ...base,
      structure: async (op, current) => {
        await new Promise((resolve) => setTimeout(resolve, 1));
        return { ...(await base.structure(op, current)), warnings: ['built remotely'], transactional: false };
      },
    };
    const b = new ScriptBuilder(remote);
    await b.drop({ phase: 3, rank: 0, itemIds: ['i1'] }, tableRef('orders'));
    expect(b.parts).toHaveLength(1);
    expect(b.parts[0]?.statements).toEqual([expect.stringContaining('orders')]);
    expect(b.warnings).toEqual(['built remotely']);
    expect(b.ownTransactionControl).toBe(true);
  });
});

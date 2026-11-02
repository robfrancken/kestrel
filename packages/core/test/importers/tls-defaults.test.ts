import { describe, expect, it } from 'vitest';

import { emptyDraft } from '#core/importers/common';

// Review of #452, item 1 (a coordinator decision): an imported SQL Server, Redshift or ClickHouse connection whose source says
// nothing about TLS starts at verify-full, as a new one does in the form. Every other server starts at Prefer.

describe('the TLS mode an imported connection starts with', () => {
  it('is verify-full for SQL Server, Redshift and ClickHouse, Prefer for other servers and off for SQLite', () => {
    expect(emptyDraft('a', 'sqlserver').ssl.mode).toBe('verify-full');
    expect(emptyDraft('a', 'redshift').ssl.mode).toBe('verify-full');
    expect(emptyDraft('a', 'clickhouse').ssl.mode).toBe('verify-full');
    for (const engine of ['postgres', 'mysql', 'mariadb'] as const)
      expect(emptyDraft('a', engine).ssl.mode, engine).toBe('prefer');
    expect(emptyDraft('a', 'sqlite').ssl.mode).toBe('disable');
  });
});

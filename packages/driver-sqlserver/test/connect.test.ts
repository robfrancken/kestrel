import { describe, expect, it } from 'vitest';

import { serverInfoOf } from '../src/server-info';

// WP 5.3 plan §2.13: the server facts read at connect.

describe('serverInfoOf', () => {
  it('reads the version and its number', () => {
    expect(serverInfoOf({ productVersion: '16.0.4175.1', engineEdition: 3 })).toEqual({
      version: '16.0.4175.1',
      versionNumber: 160041,
      flavor: null,
      managed: null,
    });
    expect(serverInfoOf({ productVersion: '14.0.3465.1', engineEdition: 2 }).versionNumber).toBe(140034);
  });

  it('names the Azure flavors', () => {
    expect(serverInfoOf({ productVersion: '12.0.2000.8', engineEdition: 5 }).flavor).toBe('azure-sql');
    expect(serverInfoOf({ productVersion: '16.0.5000.1', engineEdition: 8 }).flavor).toBe('azure-sql-mi');
    expect(serverInfoOf({ productVersion: '15.0.2000.1', engineEdition: 9 }).flavor).toBeNull();
  });

  it('refuses SQL Server before 2017, except Azure, which reports its own version line', () => {
    expect(() => serverInfoOf({ productVersion: '13.0.6300.2', engineEdition: 3 })).toThrow(
      expect.objectContaining({ code: 'UNSUPPORTED', message: 'SQL Server 2017 or later is needed.' }),
    );
  });

  it('refuses Azure Synapse', () => {
    for (const engineEdition of [6, 11])
      expect(() => serverInfoOf({ productVersion: '10.0.15665.0', engineEdition })).toThrow(
        expect.objectContaining({
          code: 'UNSUPPORTED',
          message:
            "Azure Synapse Analytics isn't supported. Connect to SQL Server, Azure SQL Database or Azure SQL " +
            'Managed Instance.',
        }),
      );
  });
});

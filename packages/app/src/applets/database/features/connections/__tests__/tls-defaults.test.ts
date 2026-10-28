import type { DriverInfo } from '@suite/contracts';
import { createMockCoreClient } from '@suite/mock-core/testing';
import { describe, expect, it } from 'vitest';

import { blankDraft, withEngine } from '../stores/draft';

// Review of #452, item 1 (a coordinator decision): SQL Server's Prefer and Require don't check the certificate, and
// Redshift's certificates chain to public authorities, so a new connection to either starts at verify-full. Every
// other server starts at Prefer.

const drivers: DriverInfo[] = await createMockCoreClient().drivers.list();
const driver = (engine: string): DriverInfo => {
  const found = drivers.find((d) => d.engine === engine);
  if (!found) throw new Error(engine);
  return found;
};
/** Redshift is a Postgres profile the mock doesn't list yet (WP 5.6): Postgres's info under its engine id. */
const redshift: DriverInfo = { ...driver('postgres'), engine: 'redshift', defaultPort: 5439 };

describe('the TLS mode a new connection starts with', () => {
  it('is verify-full for SQL Server and Redshift, and Prefer for other servers', () => {
    expect(blankDraft(driver('sqlserver')).ssl.mode).toBe('verify-full');
    expect(blankDraft(redshift).ssl.mode).toBe('verify-full');
    for (const engine of ['postgres', 'mysql', 'mariadb', 'libsql'])
      expect(blankDraft(driver(engine)).ssl.mode, engine).toBe('prefer');
    expect(blankDraft(driver('sqlite')).ssl.mode).toBe('disable');
  });

  it("follows the engine when it's still the engine's default, and keeps a mode the user chose", () => {
    const postgres = blankDraft(driver('postgres'));
    const sqlserver = withEngine(postgres, driver('postgres'), driver('sqlserver'));
    expect(sqlserver.ssl.mode).toBe('verify-full');
    expect(withEngine(sqlserver, driver('sqlserver'), driver('mysql')).ssl.mode).toBe('prefer');
    expect(withEngine(postgres, driver('postgres'), redshift).ssl.mode).toBe('verify-full');
    const sqlite = blankDraft(driver('sqlite'));
    expect(withEngine(sqlite, driver('sqlite'), driver('sqlserver')).ssl.mode).toBe('verify-full');

    const chosen = { ...postgres, ssl: { ...postgres.ssl, mode: 'require' as const, caFile: '/ca.pem' } };
    expect(withEngine(chosen, driver('postgres'), driver('sqlserver')).ssl).toEqual(chosen.ssl);
    const kept = withEngine(
      { ...sqlserver, ssl: { ...sqlserver.ssl, caFile: '/ca.pem' } },
      driver('sqlserver'),
      driver('postgres'),
    );
    expect(kept.ssl).toMatchObject({ mode: 'prefer', caFile: '/ca.pem' });
  });
});

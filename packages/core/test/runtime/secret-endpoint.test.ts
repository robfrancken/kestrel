import type { ConnectionConfig, DriverInfo } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { secretEndpoint } from '#core/runtime/secret-endpoint';
import { connectionConfig } from './fakes';

// fix/test-secret-endpoint: where a saved connection's secrets may go.

const INFO: Pick<DriverInfo, 'fields'> = {
  fields: [
    { key: 'options.caBundle', label: 'CA bundle', kind: 'file', required: false, group: 'advanced' },
    { key: 'options.flavour', label: 'Flavour', kind: 'text', required: false, group: 'advanced' },
  ],
};
const TLS_OFF = { mode: 'disable', caFile: null, certFile: null, keyFile: null } as const;
const hop = (overrides: Partial<NonNullable<ConnectionConfig['ssh']>['hops'][number]> = {}) => ({
  alias: null,
  host: 'jump',
  port: 22,
  user: 'me',
  auth: 'agent' as const,
  keyFile: null,
  ...overrides,
});
const at = (overrides: Partial<Omit<ConnectionConfig, 'storedSecrets'>> = {}): string =>
  secretEndpoint(connectionConfig(overrides), INFO);

describe('secretEndpoint', () => {
  it('changes with the engine, host, port, socket, TLS mode, SSH hops and an option that is not a file', () => {
    const base = at();
    const changes: Partial<Omit<ConnectionConfig, 'storedSecrets'>>[] = [
      { engine: 'mysql' },
      { host: 'elsewhere.example' },
      { port: 6543 },
      { socketPath: '/tmp/.s.PGSQL.5432' },
      { ssl: { ...TLS_OFF, mode: 'require' } },
      { ssh: { hops: [hop()] } },
      { options: { flavour: 'other' } },
    ];
    for (const changed of changes) expect(at(changed), JSON.stringify(changed)).not.toBe(base);
  });

  it("changes with a hop's alias, host, port or user", () => {
    const base = at({ ssh: { hops: [hop()] } });
    for (const changed of [{ alias: 'bastion' }, { host: 'other-jump' }, { port: 2222 }, { user: 'root' }])
      expect(at({ ssh: { hops: [hop(changed)] } }), JSON.stringify(changed)).not.toBe(base);
  });

  it('stays the same for the name, database, user, TLS files, file options and hop keys', () => {
    expect(
      at({
        name: 'Renamed',
        database: 'other',
        user: 'bob',
        ssl: { ...TLS_OFF, caFile: '/ca.pem' },
        options: { caBundle: '/elsewhere/ca.pem' },
      }),
    ).toBe(at());
    expect(at({ ssh: { hops: [hop({ keyFile: '/keys/id', auth: 'key' })] } })).toBe(
      at({ ssh: { hops: [hop()] } }),
    );
  });
});

import { readFileSync } from 'node:fs';
import tls from 'node:tls';

import { CLICKHOUSE_SERVER, testCaFile } from '@suite/test-env';
import { afterAll, describe, expect, it } from 'vitest';

import { closeAll, connect } from './servers';

// WP 5.5 plan §2.16 (the dev run): HTTPS with verify-full to the test service's TLS port. The gate's fetch trusts
// Node's certificate authorities only, so this file adds the test CA to the process's default store, with a Node that
// has tls.setDefaultCACertificates; it skips with its reason otherwise.

const setDefault = (tls as { setDefaultCACertificates?: (certs: string[]) => void }).setDefaultCACertificates;
const getCerts = (tls as { getCACertificates?: (kind: string) => string[] }).getCACertificates;
const supported = typeof setDefault === 'function' && typeof getCerts === 'function';

afterAll(closeAll);

describe.skipIf(!supported)('HTTPS: ClickHouse 26.8 (needs tls.setDefaultCACertificates)', () => {
  it('connects with verify-full, the certificate checked against the test CA', async () => {
    setDefault?.([...(getCerts?.('default') ?? []), readFileSync(testCaFile(), 'utf8')]);
    const session = await connect({
      port: CLICKHOUSE_SERVER.httpsPort,
      ssl: { mode: 'verify-full', ca: null, cert: null, key: null, servername: CLICKHOUSE_SERVER.host },
    });
    expect(session.server.versionNumber).toBeGreaterThanOrEqual(260800);
  });
});

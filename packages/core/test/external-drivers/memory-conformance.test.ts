import { createFakeDriver, fakeConformanceFixture, fakeSql } from '@suite/driver-api';
import { runConformanceSuite } from '@suite/driver-api/conformance';
import { createMemoryTransportPair } from '@suite/driver-api/protocol';
import { serveDriver } from '@suite/driver-protocol-sdk-node';

import { createExternalDescriptor } from '#core/external-drivers/adapter/descriptor';
import { manifestFor, memoryHost } from './memory-host';

// 4.1's acceptance 3 for external drivers (WP 5.1 PR 2): the Node SDK serves createFakeDriver() over a memory
// transport, and the adapter's descriptor runs the whole conformance suite with the fake's own fixture. Every group
// the fake passes in process passes through the protocol, except socketFactory and fetch (no relay over a memory
// transport, and protocol 1.0 has no fetch). The fake's killProcess and securityDdl aren't in protocol 1.0, so the
// manifest leaves them out and the features group checks the rest.

const fake = createFakeDriver({ password: 'fake-secret' });
const manifest = manifestFor(fake.descriptor.info);
const [hostSide, driverSide] = createMemoryTransportPair();
serveDriver([{ descriptor: fake.descriptor, bulkTables: true }], driverSide, {
  driver: { name: 'Fake over the SDK', version: '0.1.0' },
});
const host = memoryHost(hostSide, manifest);
const descriptor = createExternalDescriptor(
  manifest.engines[0]!,
  host,
  { driverId: manifest.id, version: manifest.version },
  { openRelay: () => Promise.resolve(null) },
);

runConformanceSuite(
  { ...fakeConformanceFixture(fake), descriptor },
  {
    env: { label: 'over the protocol', host: null, port: null, user: null, password: null, tempDir: null },
    databaseName: 'suite_2611020000fake_external',
    // A fake statement is always one statement; its JSON trailer may contain semicolons.
    splitStatements: (sql) => [sql],
    notice: { sql: fakeSql.notice('hello from fake'), message: 'hello from fake' },
    setTimeZoneSql: (zone) => `SET TIME ZONE '${zone}'`,
    introspectionStatements: true,
    bulkTables: true,
    skip: {
      socketFactory: 'no relay over a memory transport',
      fetch: 'protocol 1.0 has no fetch',
    },
  },
);

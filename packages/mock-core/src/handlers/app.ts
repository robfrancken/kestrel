import { CONTRACT_VERSION } from '@freetable/contracts';

import { DRIVERS } from '../fixtures/drivers';
import { defineMockHandlers } from '../runtime/define';

export default defineMockHandlers({
  'app.info': () => ({
    appVersion: '0.0.0-mock',
    contractVersion: CONTRACT_VERSION,
    platform: 'linux',
    arch: 'x64',
    dataDir: '/mock/FreeTable',
    secretStorage: { available: true, backend: 'mock', weak: false },
  }),
  'app.diagnostics': (_params, { mock }) => ({
    text: [
      'FreeTable 0.0.0-mock (mock core)',
      `Contract ${CONTRACT_VERSION}`,
      `Scenario: ${mock.scenario.name}`,
      `Drivers: ${DRIVERS.map((d) => d.engine).join(', ')}`,
      `Connections: ${mock.connections.size}, open: ${mock.open.size}`,
      'Secret storage: mock',
    ].join('\n'),
  }),
});

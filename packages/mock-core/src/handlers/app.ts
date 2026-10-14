import { brand } from '@suite/brand';
import { CONTRACT_VERSION, suiteError } from '@suite/contracts';

import { DRIVERS } from '../fixtures/drivers';
import { defineMockHandlers } from '../runtime/define';

export default defineMockHandlers({
  'app.info': () => ({
    appVersion: '0.0.0-mock',
    contractVersion: CONTRACT_VERSION,
    platform: 'linux',
    arch: 'x64',
    dataDir: `/mock/${brand.dataFolder}`,
    secretStorage: { available: true, backend: 'mock', weak: false },
  }),
  'app.diagnostics': (_params, { mock }) => ({
    text: [
      `${brand.name} 0.0.0-mock (mock core)`,
      `Contract ${CONTRACT_VERSION}`,
      `Scenario: ${mock.scenario.name}`,
      `Drivers: ${DRIVERS.map((d) => d.engine).join(', ')}`,
      `Connections: ${mock.connections.size}, open: ${mock.open.size}`,
      'Secret storage: mock',
    ].join('\n'),
  }),
  // Suite principles §5.3. Owner: F4 (WP 11.4); rejects with UNSUPPORTED until then.
  'app.openInEditor': () => {
    throw suiteError('UNSUPPORTED', 'The mock core gets app.openInEditor in WP 11.4');
  },
});

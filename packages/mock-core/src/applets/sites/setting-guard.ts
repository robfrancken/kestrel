import { suiteError } from '@suite/contracts';

import type { MockSettingGuard } from '#mock-core/runtime/setting-guards';
import { phase3Of } from './phase3-state';

// As the core: `sites.dnsPort` holds still while .test names is on.

const holdDnsPort: MockSettingGuard = (mock, change) => {
  if (!('sites.dnsPort' in change) || change['sites.dnsPort'] === mock.settings['sites.dnsPort']) return;
  if (!phase3Of(mock).system.has('testNames')) return;
  throw suiteError(
    'INVALID_INPUT',
    'Turn off .test names in System integration first, then change the port and turn it on again.',
    { data: { reason: 'testNamesOn' } },
  );
};

export default holdDnsPort;

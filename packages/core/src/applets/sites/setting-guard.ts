import { suiteError } from '@suite/contracts';

import type { SettingGuard } from '#core/server/setting-guards';

// `sites.dnsPort` holds still while .test names is on. The system's resolver and the responder move only when .test
// names is applied again (system/changes.ts), so a new port before that would leave .test names unanswered once the
// core restarts. Setting the port it already has is fine.

const holdDnsPort: SettingGuard = (store, change) => {
  if (!('sites.dnsPort' in change) || change['sites.dnsPort'] === store.settings.get()['sites.dnsPort'])
    return;
  if (store.siteSystemChanges.get('testNames') === null) return;
  throw suiteError(
    'INVALID_INPUT',
    'Turn off .test names in System integration first, then change the port and turn it on again.',
    { data: { reason: 'testNamesOn' } },
  );
};

export default holdDnsPort;

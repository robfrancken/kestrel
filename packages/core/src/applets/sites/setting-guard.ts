import { suiteError } from '@suite/contracts';

import type { SettingGuard } from '#core/server/setting-guards';

// `sites.dnsPort` holds still while .test names is on. The system's resolver and the responder move only when .test
// names is applied again (system/changes.ts), so a new port before that would leave .test names unanswered once the
// core restarts. Setting the port it already has is fine, and so is the port the resolver points at (the setting can
// move while a change waits for its approval, before the record holds it).

const holdDnsPort: SettingGuard = (store, change) => {
  const port = change['sites.dnsPort'];
  if (port === undefined || port === store.settings.get()['sites.dnsPort']) return;
  const recorded = store.siteSystemChanges.get('testNames');
  if (recorded === null || port === recorded.details.dnsPort) return;
  throw suiteError(
    'INVALID_INPUT',
    'Turn off .test names in System integration first, then change the port and turn it on again.',
    { data: { reason: 'testNamesOn' } },
  );
};

export default holdDnsPort;

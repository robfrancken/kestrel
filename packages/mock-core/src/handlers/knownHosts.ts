import { suiteError } from '@suite/contracts';

import { defineMockHandlers } from '../runtime/define';

export default defineMockHandlers({
  'knownHosts.list': (_params, { mock }) => structuredClone(mock.knownHosts),
  'knownHosts.remove': ({ id }, { mock }) => {
    const host = mock.knownHosts.find((k) => k.id === id);
    if (!host) throw suiteError('NOT_FOUND', `Known host ${id} not found`);
    if (host.source === 'openssh')
      throw suiteError('INVALID_INPUT', 'Entries from ~/.ssh/known_hosts are read-only', {
        hint: 'Remove it from ~/.ssh/known_hosts instead.',
      });
    mock.knownHosts = mock.knownHosts.filter((k) => k.id !== id);
  },
});

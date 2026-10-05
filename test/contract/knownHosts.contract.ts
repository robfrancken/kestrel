import { expect } from 'vitest';

import { contract } from './_harness';

// knownHosts.* (spec 02 §5.6). Owner: WP 1.7. The core starts with no entries of its own; OpenSSH's file is read-only.

contract('knownHosts', ({ test }) => {
  test('lists entries, and refuses to remove an OpenSSH one or an unknown id', async ({ core }) => {
    const list = await core.knownHosts.list();
    for (const entry of list) expect(['suite', 'openssh']).toContain(entry.source);
    const fromOpenSsh = list.find((k) => k.source === 'openssh');
    if (fromOpenSsh) {
      await expect(core.knownHosts.remove({ id: fromOpenSsh.id })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      });
    }
    await expect(core.knownHosts.remove({ id: 'no-such-host' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

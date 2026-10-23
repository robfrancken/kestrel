import { withBrand } from '@suite/brand';
import type { ServerChangeRequest } from '@suite/contracts';

import { refusal } from '#core/applets/deploy/refusals';
import { bodyHash, parseManaged } from '../header';
import type { AreaModule } from '../area';
import { isManagedPath, managedMode } from '../templates';

// Keep live (deploy Phase 2 plan §2 choice 12, §3.2): a hand-edited managed file keeps its live body, and its header
// is stamped again with that body's hash, so the edit becomes the recorded body. The body never changes; the file goes
// back to root's, with its managed mode. Nothing is validated or reloaded: only a comment changed.

export const keepLive: AreaModule<Extract<ServerChangeRequest, { area: 'keepLive' }>> = {
  reads(request) {
    // A file in the managed folders that {brand} didn't name is never one it wrote.
    if (!isManagedPath(request.path))
      throw refusal(
        'INVALID_INPUT',
        'notManaged',
        withBrand(`${request.path} isn’t a file {applet.deploy} manages`),
      );
    return { paths: [request.path], appUser: false };
  },

  plan({ request, live }) {
    const file = live.get(request.path);
    const managed = file?.kind === 'file' ? parseManaged(file.text) : null;
    if (managed === null || managed.hash === bodyHash(managed.body))
      throw refusal('INVALID_INPUT', 'notManaged', `${request.path} has no hand edit to keep`);
    return {
      riskClass: 'write',
      operations: [
        {
          kind: 'file',
          path: request.path,
          owner: 'root',
          group: 'root',
          mode: managedMode(request.path),
          body: managed.body,
          label: managed.label,
        },
      ],
    };
  },
};

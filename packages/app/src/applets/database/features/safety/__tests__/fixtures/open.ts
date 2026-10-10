import type { MountedApp } from '../../../../../../shell/mount';
import { openConnection } from '../../../../../../shell/__tests__/harness';

/** Opens a fixture connection, accepting SSH host keys once (prod-eu) and typing a password (dev-maria asks). */
export async function openAccepting(app: MountedApp, id: string): Promise<void> {
  const client = app.shell.core.client;
  const off = client.on('prompt.request', (request) => {
    if (request.kind === 'hostKey')
      void client.prompts.respond({
        promptId: request.promptId,
        response: { kind: 'hostKey', decision: 'acceptOnce' },
      });
    else if (request.kind === 'secret')
      void client.prompts.respond({
        promptId: request.promptId,
        response: { kind: 'secret', value: 'password', remember: false },
      });
  });
  try {
    await openConnection(app, id);
  } finally {
    off();
  }
}

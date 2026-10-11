import type { CoreClient } from '@suite/rpc';
import { expect } from 'vitest';

import { contract, nextEvent, type TargetName } from './_harness';

// prompts.* (spec 02 §2.12, §5.7). Owner: WP 1.6. The password prompt comes before the network, so the core can ask
// for a Postgres connection that has no server; finishing the open needs one, so that case stays on the mock (the
// Postgres flow is covered against Docker by packages/core/test/integration).

/** A connection without SSH whose password policy is ask. */
async function askingConnection(core: CoreClient, target: TargetName): Promise<string> {
  if (target === 'core') {
    const saved = await core.connections.save({
      draft: {
        name: 'asks',
        engine: 'postgres',
        groupId: null,
        color: null,
        environment: 'development',
        safeMode: 'default',
        host: '127.0.0.1',
        port: 9,
        socketPath: null,
        database: 'postgres',
        user: 'nobody',
        file: null,
        ssl: { mode: 'disable', caFile: null, certFile: null, keyFile: null },
        ssh: null,
        options: {},
        secretPolicy: { dbPassword: 'ask' },
      },
    });
    return saved.id;
  }
  const { connections } = await core.connections.list();
  const asking = connections.find((c) => c.secretPolicy.dbPassword === 'ask' && !c.ssh);
  if (!asking) throw new Error('The fixture needs a connection whose password policy is ask');
  return asking.id;
}

contract('prompts', ({ test }) => {
  test('rejects an answer to a prompt that is not open', async ({ core }) => {
    await expect(
      core.prompts.respond({ promptId: 'no-such-prompt', response: { kind: 'hostKey', decision: 'reject' } }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  test(
    'asks the opening window for a password and continues with its answer',
    async ({ core }) => {
      const { connections } = await core.connections.list();
      const asking = connections.find((c) => c.secretPolicy.dbPassword === 'ask' && !c.ssh);
      if (!asking) throw new Error('The fixture needs a connection whose password policy is ask');
      const request = nextEvent(core, 'prompt.request');
      const opened = core.connections.open({ id: asking.id });
      const prompt = await request;
      expect(prompt).toMatchObject({ kind: 'secret', connectionId: asking.id, secret: 'dbPassword' });
      await core.prompts.respond({
        promptId: prompt.promptId,
        response: { kind: 'secret', value: 'secret', remember: false },
      });
      await expect(opened).resolves.toMatchObject({ connectionId: asking.id });
    },
    { mockOnly: 'C1 (needs a Postgres server)' },
  );

  test('fails the waiting operation with PROMPT_CANCELLED when the user cancels', async ({
    core,
    target,
  }) => {
    const id = await askingConnection(core, target);
    const request = nextEvent(core, 'prompt.request');
    const opened = core.connections.open({ id });
    const { promptId } = await request;
    await core.prompts.respond({ promptId, response: { kind: 'secret', value: null, remember: false } });
    await expect(opened).rejects.toMatchObject({ code: 'PROMPT_CANCELLED' });
  });
});

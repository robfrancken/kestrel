import { expect } from 'vitest';

import { contract, nextEvent } from './_harness';

// prompts.* (spec 02 §2.12, §5.7). Owner: WP 1.6. Cases that need a live connection run on the core once the
// SQLite driver lands (WP 1.3) and are switched on at C1; packages/core/test/runtime covers them with FakeDriver.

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
    { mockOnly: '1.3' },
  );

  test(
    'fails the waiting operation with PROMPT_CANCELLED when the user cancels',
    async ({ core }) => {
      const { connections } = await core.connections.list();
      const asking = connections.find((c) => c.secretPolicy.dbPassword === 'ask' && !c.ssh);
      if (!asking) throw new Error('The fixture needs a connection whose password policy is ask');
      const request = nextEvent(core, 'prompt.request');
      const opened = core.connections.open({ id: asking.id });
      const { promptId } = await request;
      await core.prompts.respond({ promptId, response: { kind: 'secret', value: null, remember: false } });
      await expect(opened).rejects.toMatchObject({ code: 'PROMPT_CANCELLED' });
    },
    { mockOnly: '1.3' },
  );
});

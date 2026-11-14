import { describe, expect, it } from 'vitest';

import { serverDraft, useDeployCore } from '../service/core';
import { profile } from './fixtures';

// deploy.provision.* through the core's RPC (deploy Phase 3 plan §5.2): every method reaches the provisioner, and
// the refusals that need nothing from the Server come before any connection. The check, the plan and the run
// themselves are check.test.ts', plan.test.ts' and run.test.ts'.

const start = useDeployCore();

const rejection = (promise: Promise<unknown>) =>
  promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (error: unknown) => error,
  );

describe('deploy.provision.*', () => {
  it('reaches the provisioner for every method', async () => {
    const { client } = start();
    const { id: serverId } = await client.servers.create({ draft: serverDraft() });
    expect(await client.deploy.provision.list({ serverId })).toEqual({ runs: [], nextCursor: null });
    await client.deploy.provision.discard({ planId: 'pp_none' });
    for (const call of [
      client.deploy.provision.get({ provisionId: 'prov_none' }),
      client.deploy.provision.resume({ provisionId: 'prov_none' }),
      client.deploy.provision.cancel({ provisionId: 'prov_none' }),
      client.deploy.provision.check({ serverId: 'srv_none' }),
    ])
      expect(await rejection(call)).toMatchObject({ code: 'NOT_FOUND' });
    expect(
      await rejection(client.deploy.provision.apply({ planId: 'pp_none', hash: 'a'.repeat(64) })),
    ).toMatchObject({
      code: 'PREVIEW_REQUIRED',
      data: { reason: 'missing' },
    });
  });

  it('refuses a Server that logs in with a password before it connects', async () => {
    const { client } = start();
    const { id: serverId } = await client.servers.create({ draft: serverDraft({ auth: 'password' }) });
    expect(await rejection(client.deploy.provision.plan({ serverId, profile }))).toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'keyLoginRequired' },
    });
  });
});

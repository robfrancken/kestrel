import { describe, expect, it, vi } from 'vitest';

import { PROJECT_IDS } from '../src/testing';
import { setup } from './helpers';

// 2.84.0 in the mock: a connection an agent proposed over MCP. The mock has no bridge, so the `agent-proposal` scenario
// starts with one waiting; a save with its password stores one and ends it, and a dismiss ends it too.

describe('connections an agent proposed', () => {
  it('none in a scenario without them', async () => {
    const { core, close } = setup({ scenario: 'projects' });
    try {
      expect(await core.connections.proposals.list()).toEqual([]);
      await core.connections.proposals.dismiss({ id: 'prop_gone' });
    } finally {
      close();
    }
  });

  it('lists the waiting one with no secret, saves it with its password once, and ends it', async () => {
    const { core, close } = setup({ scenario: 'agent-proposal' });
    try {
      const changed = vi.fn();
      core.on('connections.proposals.changed', changed);
      const [proposal, ...rest] = await core.connections.proposals.list();
      expect(rest).toEqual([]);
      expect(proposal).toMatchObject({
        client: 'claude-code',
        hasPassword: true,
        link: { projectId: PROJECT_IDS.shop, environmentKey: 'local', tag: 'local' },
        draft: {
          name: 'migrationexplorer',
          engine: 'mysql',
          host: '127.0.0.1',
          port: 3306,
          database: 'migrationexplorer',
          user: 'root',
        },
      });
      expect(proposal!.draft.secrets).toBeUndefined();

      const passwordFrom = { kind: 'proposal', proposalId: proposal!.id } as const;
      await expect(core.connections.test({ draft: proposal!.draft, passwordFrom })).resolves.toMatchObject({
        ok: true,
      });
      const saved = await core.connections.save({ draft: proposal!.draft, passwordFrom });
      expect(saved.storedSecrets).toEqual(['dbPassword']);
      expect(await core.connections.proposals.list()).toEqual([]);
      await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
      await expect(core.connections.save({ draft: proposal!.draft, passwordFrom })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'proposalGone' },
      });
    } finally {
      close();
    }
  });

  it('a dismiss ends it; one that’s gone already does nothing', async () => {
    const { core, close } = setup({ scenario: 'agent-proposal' });
    try {
      const [proposal] = await core.connections.proposals.list();
      await core.connections.proposals.dismiss({ id: proposal!.id });
      await core.connections.proposals.dismiss({ id: proposal!.id });
      expect(await core.connections.proposals.list()).toEqual([]);
    } finally {
      close();
    }
  });
});

import { afterEach, describe, expect, it } from 'vitest';

import { useConnectionsUiStore } from '../stores/ui';
import { byTestId, click, mountConnections, settle, waitFor, watchRequests, type TestApp } from './helpers';

// 2.84.0: a connection an agent proposed over MCP. A quiet notice at the top of the list names the agent and where the
// database is, with Review (the new-connection form, filled) and Dismiss; nothing is saved from the notice. The mock's
// `agent-proposal` scenario starts with claude-code's proposal for shop's Local environment.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const NOTICE = 'connections.proposal.prop_migrationexplorer';
const text = (id: string): string => byTestId(id)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

describe('a connection an agent proposed', () => {
  it('shows nothing while none waits', async () => {
    app = await mountConnections({ scenario: 'projects' });
    expect(byTestId('connections.proposals')).toBeNull();
  });

  it('names the agent and the database, one notice each, and Review opens the form filled from it', async () => {
    app = await mountConnections({ scenario: 'agent-proposal' });
    await waitFor(NOTICE);
    expect(text(NOTICE)).toContain(
      'claude-code suggested a database: mysql · root@127.0.0.1:3306/migrationexplorer',
    );
    const requests = watchRequests(app);

    await click(`${NOTICE}.review`);
    await settle();
    const form = useConnectionsUiStore().form;
    expect(form).toMatchObject({
      connectionId: null,
      initial: {
        engine: 'mysql',
        host: '127.0.0.1',
        port: 3306,
        database: 'migrationexplorer',
        user: 'root',
      },
      fromProposal: {
        proposalId: 'prop_migrationexplorer',
        client: 'claude-code',
        hasPassword: true,
        link: { environmentKey: 'local', tag: 'local' },
      },
    });
    expect(form?.initial).not.toHaveProperty('secrets');
    // Review saves nothing, and the proposal keeps waiting until a save or a dismiss.
    expect(requests.map((r) => r.method)).not.toContain('connections.save');
    expect(await app.mock.createClient().connections.proposals.list()).toHaveLength(1);
  });

  it('Dismiss ends it, and the notice goes', async () => {
    app = await mountConnections({ scenario: 'agent-proposal' });
    await waitFor(NOTICE);
    await click(`${NOTICE}.dismiss`);
    await settle();
    expect(byTestId(NOTICE)).toBeNull();
    expect(await app.mock.createClient().connections.proposals.list()).toEqual([]);
  });

  it('follows the core: a proposal ended elsewhere leaves the list', async () => {
    app = await mountConnections({ scenario: 'agent-proposal' });
    await waitFor(NOTICE);
    await app.mock.createClient().connections.proposals.dismiss({ id: 'prop_migrationexplorer' });
    await settle();
    expect(byTestId(NOTICE)).toBeNull();
  });
});

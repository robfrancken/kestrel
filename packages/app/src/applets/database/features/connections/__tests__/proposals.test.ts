import { PROJECT_IDS } from '@suite/mock-core/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { useConnectionsUiStore } from '../stores/ui';
import {
  byTestId,
  click,
  mountConnections,
  settle,
  type,
  waitFor,
  watchRequests,
  type TestApp,
} from './helpers';

// 2.84.0: a connection an agent proposed over MCP. A quiet notice at the top of the list names the agent and where the
// database is, with Review (the new-connection form, filled) and Dismiss; nothing is saved from the notice. The mock's
// `agent-proposal` scenario starts with claude-code's proposal for shop's Local environment.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const NOTICE = 'connections.proposal.prop_migrationexplorer';
const PASSWORD = 'connections.form.secret.dbPassword';
/** The form loads lazily: in a busy run that takes longer than the harness's 2 s wait. */
const LOAD_MS = 10_000;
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

describe('the form a proposal fills', () => {
  async function review(): Promise<void> {
    await waitFor(NOTICE);
    await click(`${NOTICE}.review`);
    await waitFor('connections.form.fromProposal', LOAD_MS);
  }

  it('says who suggested it and where its password is, saves with that password, joins the agent’s environment, and ends the proposal', async () => {
    app = await mountConnections({ scenario: 'agent-proposal' });
    await review();
    expect(text('connections.form.fromProposal')).toBe(
      'Suggested by claude-code. Nothing is saved until you press Save.',
    );
    const password = byTestId(PASSWORD) as HTMLInputElement;
    expect(password.placeholder).toBe('Password from claude-code');
    expect(password.disabled).toBe(true);
    const requests = watchRequests(app);

    await click('connections.form.save');
    await settle();
    const save = requests.find((r) => r.method === 'connections.save')!.params as {
      draft: { secrets?: unknown; environment: string; host: string };
      passwordFrom: unknown;
    };
    expect(save.passwordFrom).toEqual({ kind: 'proposal', proposalId: 'prop_migrationexplorer' });
    expect(save.draft.secrets).toBeUndefined();
    expect(save.draft).toMatchObject({ environment: 'local', host: '127.0.0.1' });
    expect(requests.find((r) => r.method === 'projects.link')?.params).toMatchObject({
      projectId: PROJECT_IDS.shop,
      environmentKey: 'local',
      applet: 'database',
      kind: 'connection',
    });
    const core = app.mock.createClient();
    const saved = (await core.connections.list()).connections.find((c) => c.name === 'migrationexplorer');
    expect(saved?.storedSecrets).toEqual(['dbPassword']);
    expect(await core.connections.proposals.list()).toEqual([]);
    expect(useConnectionsUiStore().form).toBeNull();
    expect(byTestId(NOTICE)).toBeNull();
  });

  it('takes a typed password instead, and the proposal is done once saved', async () => {
    app = await mountConnections({ scenario: 'agent-proposal' });
    await review();
    await click(`${PASSWORD}.typeInstead`);
    expect((byTestId(PASSWORD) as HTMLInputElement).disabled).toBe(false);
    await type(byTestId(PASSWORD), 'mine');
    const requests = watchRequests(app);
    await click('connections.form.save');
    await settle();
    const save = requests.find((r) => r.method === 'connections.save')!.params as {
      draft: { secrets?: Record<string, string> };
      passwordFrom?: unknown;
    };
    expect(save.passwordFrom).toBeUndefined();
    expect(save.draft.secrets).toEqual({ dbPassword: 'mine' });
    expect(await app.mock.createClient().connections.proposals.list()).toEqual([]);
  });

  it('when the proposal is gone, says so and lets the password be typed', async () => {
    app = await mountConnections({ scenario: 'agent-proposal' });
    await review();
    await app.mock.createClient().connections.proposals.dismiss({ id: 'prop_migrationexplorer' });
    await click('connections.form.save');
    await settle();
    await waitFor('connections.form.saveError');
    expect(text('connections.form.fromProposal')).toBe(
      'This suggestion is gone, and its password with it: type the password.',
    );
    expect((byTestId(PASSWORD) as HTMLInputElement).disabled).toBe(false);
    expect(useConnectionsUiStore().form).not.toBeNull();
  });
});

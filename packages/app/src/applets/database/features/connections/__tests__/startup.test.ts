import type { PreConnectCommand } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { statementCount } from '../composables/startup';
import { useConnectionDraftStore } from '../stores/draft';
import { useConnectionsUiStore } from '../stores/ui';
import {
  byTestId,
  click,
  CONNECTION_IDS,
  mountConnections,
  openMore,
  settle,
  texts,
  type,
  waitFor,
  type TestApp,
} from './helpers';
import { off } from '#app/shell/__tests__/tooltip';

// Database 1.x §7.1 (CONN-11): the form's collapsed Startup section, its summary and the startup SQL's inline
// problems.

/** The form loads lazily, slowly while every test file transforms in parallel. */
const FORM_LOADS_MS = 10_000;

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const input = (id: string): HTMLInputElement => {
  const el = byTestId(id);
  if (!el) throw new Error(`No ${id}`);
  return el as HTMLInputElement;
};

const AWS: PreConnectCommand = {
  command: '/opt/homebrew/bin/aws',
  args: ['rds', 'generate-db-auth-token', '--hostname', '{host}'],
  env: { AWS_PROFILE: 'dev' },
  cwd: null,
  output: 'password',
  timeoutSeconds: 30,
};

/** Opens the form on staging-shop after giving it startup SQL and a command in the mock's store. */
async function editShop(
  testApp: TestApp,
  fields: { startupSql?: string | null; preConnect?: PreConnectCommand | null },
): Promise<void> {
  const stored = testApp.mock.state.connections.get(CONNECTION_IDS.stagingShop);
  if (!stored) throw new Error('No staging-shop');
  Object.assign(stored, fields);
  useConnectionsUiStore().openForm({ connectionId: CONNECTION_IDS.stagingShop });
  await waitFor('connections.form.body', FORM_LOADS_MS);
  await settle();
}

const summary = (): string => byTestId('connections.form.startup.summary')?.textContent?.trim() ?? '';
/** The startup SQL's problems wait for typing to pause. */
const problems = async (): Promise<string[]> => {
  await settle(400);
  return texts('[data-testid^="connections.form.startup.problem."]');
};

describe('the Startup section', () => {
  it('is collapsed, after SSH, and summarises what is set', async () => {
    app = await mountConnections();
    await editShop(app, { startupSql: 'SET NAMES utf8mb4;\n-- a note\n;SELECT 1', preConnect: AWS });
    await openMore();
    expect(byTestId('connections.form.startup.toggle')?.getAttribute('aria-expanded')).toBe('false');
    expect(byTestId('connections.form.startup.sql')).toBeNull();
    expect(summary()).toBe('Startup SQL: 2 statements · Pre-connect: aws');
    const form = byTestId('connections.form.body');
    const order = [...(form?.querySelectorAll('[data-testid]') ?? [])].map((el) =>
      el.getAttribute('data-testid'),
    );
    expect(order.indexOf('connections.form.startup.toggle')).toBeGreaterThan(
      order.indexOf('connections.form.ssh.enabled'),
    );

    useConnectionDraftStore().draft!.preConnect = null;
    await settle();
    expect(summary()).toBe('Startup SQL: 2 statements');
    useConnectionDraftStore().draft!.startupSql = null;
    await settle();
    expect(summary()).toBe('');
  });

  it('is there for SQLite too', async () => {
    app = await mountConnections();
    await click('connections.welcome.new');
    await waitFor('connections.form.body', FORM_LOADS_MS);
    await click('connections.form.engine.sqlite');
    await openMore();
    await click('connections.form.startup.toggle');
    expect(await waitFor('connections.form.startup.sql')).not.toBeNull();
    expect(byTestId('connections.form.startup.help')?.textContent).toContain(
      'Runs on every new session after connecting. Session settings and reads only. Reconnect to apply a change to sessions already open.',
    );
  });

  it('shows the startup rule’s problems inline and keeps Save disabled until they are fixed', async () => {
    app = await mountConnections();
    await editShop(app, {});
    await openMore();
    await click('connections.form.startup.toggle');
    await waitFor('connections.form.startup.sql');
    const store = useConnectionDraftStore();
    store.draft!.startupSql =
      'SET NAMES utf8mb4;\nINSERT INTO t VALUES (1);\nSET GLOBAL max_connections = 10;\nUSE shop;\n/*!99999 SELECT 1 */ SET autocommit = 0';
    expect(await problems()).toEqual([
      'Statement 2: INSERT writes data. Startup SQL may only change session settings or read.',
      "Statement 3: SET changes the server's settings, not this session's.",
      "Statement 4: USE switches databases; choose the connection's database instead.",
      "Statement 5: executable comments (/*! … */ or /*M! … */) aren't allowed in startup SQL.",
    ]);
    expect(off('connections.form.save')).toBe(true);

    store.draft!.startupSql = "SET NAMES utf8mb4; SET @x = '\\', GLOBAL max_connections = 1 -- '";
    expect(await problems()).toEqual([
      "Startup SQL can't contain a backslash on this engine: the server's settings decide whether it escapes a quote.",
    ]);
    expect(off('connections.form.save')).toBe(true);

    store.draft!.startupSql = 'SET NAMES utf8mb4; SELECT 1';
    expect(await problems()).toEqual([]);
    expect(byTestId('connections.form.startup.allowed')?.textContent).toContain('2 statements, all allowed');
    expect(off('connections.form.save')).toBe(false);
  });

  it('round-trips both fields when another field is edited, and stores blank SQL as null', async () => {
    app = await mountConnections();
    await editShop(app, { startupSql: 'SET NAMES utf8mb4', preConnect: AWS });
    await type(input('connections.form.name'), 'staging');
    await click('connections.form.save');
    expect(app.mock.state.connections.get(CONNECTION_IDS.stagingShop)).toMatchObject({
      name: 'staging',
      startupSql: 'SET NAMES utf8mb4',
      preConnect: AWS,
    });

    await editShop(app, {});
    await openMore();
    await click('connections.form.startup.toggle');
    await waitFor('connections.form.startup.sql');
    useConnectionDraftStore().draft!.startupSql = '  \n ';
    await click('connections.form.save');
    expect(app.mock.state.connections.get(CONNECTION_IDS.stagingShop)?.startupSql).toBeNull();
  });
});

describe('the startup statement count', () => {
  // WP 5.3 (§2.18): a SQL Server batch holds statements without semicolons; the summary counts each.
  it('counts the statements inside a SQL Server batch', () => {
    expect(statementCount('SET NOCOUNT ON\nSET LANGUAGE British\nGO\nSELECT 1', 'sqlserver')).toBe(3);
    expect(statementCount("SET TIME ZONE 'UTC'; SELECT 1", 'postgres')).toBe(2);
  });
});

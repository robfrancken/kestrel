import type { ObjectRef } from '@suite/contracts';

import {
  byTestId,
  CONNECTION_IDS,
  mountTestApp,
  openConnection,
  settle,
  waitFor,
  type TestApp,
} from '#app/shell/__tests__/harness';
import { useConnectionsStore } from '#app/shell/stores/connections';
import type { FeatureDefinition } from '#app/shell/types';
import feature from '../feature';
import catalog from '../locales/en.json';

// Shared set-up for the structure feature's tests: the real shell on the mock core with this feature registered.

export { byTestId, CONNECTION_IDS, settle, waitFor, type TestApp };

/**
 * Saves and opens a connection of `engine` on the mock's Postgres data (WP 5.6: CockroachDB and Amazon Redshift, which
 * the mock serves as Postgres with their own capabilities), and makes it the active one.
 */
export async function openEngine(app: TestApp, engine: 'cockroachdb' | 'redshift'): Promise<string> {
  const saved = await app.shell.core.client.connections.save({
    draft: {
      name: engine,
      engine,
      groupId: null,
      color: null,
      environment: 'development',
      safeMode: 'off',
      host: 'db.example.test',
      port: engine === 'redshift' ? 5439 : 26257,
      socketPath: null,
      database: 'shop',
      user: 'suite',
      file: null,
      ssl: { mode: 'verify-full', caFile: null, certFile: null, keyFile: null },
      ssh: null,
      options: {},
      secretPolicy: {},
    },
  });
  app.shell.connections.upsert(saved);
  await openConnection(app, saved.id);
  return saved.id;
}

/**
 * Makes an open PostgreSQL connection read as one detected as CockroachDB (WP 5.6): the core keeps the saved engine,
 * `postgres`, and reports the server's version, `CockroachDB CCL v…`.
 */
export function detectAsCockroachdb(connectionId: string): void {
  const connections = useConnectionsStore();
  const info = connections.infos[connectionId];
  if (!info) throw new Error(`Connection ${connectionId} is not open`);
  connections.opened({ ...info, serverVersion: 'CockroachDB CCL v25.4.18', serverVersionNumber: 250418 });
}

export async function mountStructure(
  connectionId: string = CONNECTION_IDS.localSqlite,
  extra: FeatureDefinition[] = [],
): Promise<TestApp> {
  const app = await mountTestApp({
    features: [{ feature, applet: 'database' }, ...extra.map((f) => ({ feature: f, applet: 'database' }))],
    catalogs: [catalog],
  });
  answerPrompts(app);
  await openConnection(app, connectionId);
  return app;
}

/** Accepts host keys and answers password prompts, as a user connecting to prod-eu would. */
export function answerPrompts(app: TestApp): void {
  const core = app.shell.featureContext.core;
  core.on('prompt.request', (request) => {
    const response =
      request.kind === 'hostKey'
        ? ({ kind: 'hostKey', decision: 'acceptOnce' } as const)
        : request.kind === 'secret'
          ? ({ kind: 'secret', value: 'secret', remember: false } as const)
          : { kind: 'keyboardInteractive' as const, answers: [] as string[] };
    void core.prompts.respond({ promptId: request.promptId, response });
  });
}

/** The fixture object `name` in the connection's current database, as the core reports it. */
export async function findRef(app: TestApp, connectionId: string, name: string): Promise<ObjectRef> {
  const core = app.shell.featureContext.core;
  const info = await core.connections.open({ id: connectionId });
  const database = info.currentDatabase;
  const schemas = await core.schema.schemas({ connectionId, database });
  for (const schema of schemas.length > 0 ? schemas.filter((s) => !s.isSystem).map((s) => s.name) : [null]) {
    const nodes = await core.schema.objects({ connectionId, database, schema });
    const found = nodes.find((n) => n.ref.name === name);
    if (found) return found.ref;
  }
  throw new Error(`No fixture object ${name}`);
}

/** Every table and view of the fixture connection's current database. */
export async function fixtureRelations(app: TestApp, connectionId: string): Promise<ObjectRef[]> {
  const core = app.shell.featureContext.core;
  const info = await core.connections.open({ id: connectionId });
  const database = info.currentDatabase;
  const schemas = await core.schema.schemas({ connectionId, database });
  const refs: ObjectRef[] = [];
  for (const schema of schemas.length > 0 ? schemas.filter((s) => !s.isSystem).map((s) => s.name) : [null]) {
    const nodes = await core.schema.objects({
      connectionId,
      database,
      schema,
      kinds: ['table', 'view', 'materializedView'],
    });
    refs.push(...nodes.map((n) => n.ref));
  }
  return refs;
}

/**
 * Opens the structure tab for `ref` and waits for it to load; then, unless `overview`, opens its editor ("Change the
 * structure…", UI-15) when it has one.
 */
export async function openStructure(
  app: TestApp,
  ref: ObjectRef,
  { overview = false }: { overview?: boolean } = {},
): Promise<HTMLElement> {
  await app.shell.featureContext.commands.execute('structure.open', { ref });
  await eventually(() => {
    if (byTestId('structure.loaded')?.getAttribute('data-ref') !== ref.name)
      throw new Error(`${ref.name} not shown`);
  }, 20_000);
  const edit = byTestId('structure.edit');
  if (!overview && edit) {
    edit.click();
    await waitFor('structure.toolbar', 20_000);
  }
  return byTestId('structure.tab') as HTMLElement;
}

/** Switches the structure tab to a section (Reka tabs activate on mousedown). */
export async function showSection(section: string): Promise<HTMLElement> {
  const trigger = await waitFor(`structure.section.${section}`, 20_000);
  trigger.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
  await settle();
  return waitFor(`structure.${section}`, 20_000);
}

export async function click(id: string): Promise<void> {
  (await waitFor(id, 20_000)).click();
  await settle();
}

/** Types into an input the way a user does (value, then the input event Vue listens to). */
export async function type(id: string, value: string): Promise<void> {
  const input = (await waitFor(id)) as HTMLInputElement | HTMLTextAreaElement;
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await settle();
}

/** Picks an option in a native select. */
export async function select(id: string, value: string): Promise<void> {
  const element = (await waitFor(id)) as HTMLSelectElement;
  element.value = value;
  element.dispatchEvent(new Event('change', { bubbles: true }));
  await settle();
}

/** The text CodeMirror shows inside an element (one line per .cm-line). */
export function editorText(element: Element | null): string {
  return [...(element?.querySelectorAll('.cm-line') ?? [])].map((line) => line.textContent ?? '').join('\n');
}

export async function waitForEditorText(id: string, timeoutMs = 20_000): Promise<string> {
  const started = Date.now();
  for (;;) {
    const text = editorText(byTestId(id));
    if (text.length > 0) return text;
    if (Date.now() - started > timeoutMs) throw new Error(`No editor text in ${id}`);
    await settle(10);
  }
}

/** Waits until `check` passes (or throws its last error). */
export async function eventually(check: () => void | Promise<void>, timeoutMs = 3000): Promise<void> {
  const started = Date.now();
  for (;;) {
    try {
      await check();
      return;
    } catch (error) {
      if (Date.now() - started > timeoutMs) throw error;
      await settle(10);
    }
  }
}

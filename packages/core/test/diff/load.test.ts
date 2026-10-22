import { describe, expect, it } from 'vitest';

import { setupScopes } from './fake-scopes';

// loadScope (WP 5.12 §2.2): one side's model through the introspector, reported to the console log with origin `app`,
// in a fixed number of calls when the driver has Introspector.tables.

const names = (items: { ref: { name: string } }[]) => items.map((i) => i.ref.name).sort();

describe('loadScope', () => {
  it("loads one scope's tables and views, and nothing of another scope", async () => {
    const setup = await setupScopes();
    const staging = await setup.load('staging');
    expect(names(staging.tables)).toEqual(['audit', 'people']);
    expect(names(staging.views)).toEqual(['people_view']);
    expect(staging.views[0]?.ddl).toContain('CREATE VIEW');
    expect(names((await setup.load('public')).tables)).toEqual(['people']);
  });

  it('reads the same model through tables() as through table() per table', async () => {
    const bulk = await setupScopes();
    const single = await setupScopes({ fake: { bulkTables: false } });
    expect(await bulk.load('staging')).toEqual(await single.load('staging'));
    const sent = (setup: typeof bulk) =>
      setup
        .consoleEntries({ origin: 'app' })
        .map((e) => e.sql)
        .join('\n');
    expect(sent(bulk)).toContain(`fake_introspect('tables')`);
    expect(sent(bulk)).not.toContain(`fake_introspect('table')`);
    expect(sent(single).match(/fake_introspect\('table'\)/g)).toHaveLength(2);
  });

  it("asks the introspector nothing about kinds that weren't asked for", async () => {
    const setup = await setupScopes();
    const model = await setup.load('staging', { kinds: new Set(['view']) });
    expect(model.tables).toEqual([]);
    expect(names(model.views)).toEqual(['people_view']);
    const sent = setup
      .consoleEntries({ origin: 'app' })
      .map((e) => e.sql)
      .join('\n');
    expect(sent).not.toMatch(/fake_introspect\('tables?'\)/);
  });

  it('refuses a scope with more objects than a diff can hold', async () => {
    const setup = await setupScopes();
    await expect(setup.load('staging', { maxObjects: 2 })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'diffTooLarge' },
    });
  });

  it('stops with CANCELLED between calls once the request is aborted', async () => {
    const setup = await setupScopes({ fake: { bulkTables: false } });
    const controller = new AbortController();
    const loading = setup.load('staging', { signal: controller.signal });
    controller.abort();
    await expect(loading).rejects.toMatchObject({ code: 'CANCELLED' });
  });

  it('reports every catalog statement to the console log, with origin app', async () => {
    const setup = await setupScopes();
    const before = setup.consoleEntries().length;
    await setup.load('staging');
    const entries = setup.consoleEntries().slice(before);
    expect(entries.length).toBeGreaterThanOrEqual(3);
    expect(entries.every((e) => e.origin === 'app')).toBe(true);
    const sent = entries.map((e) => e.sql).join('\n');
    for (const method of ['objects', 'tables', 'ddl']) expect(sent).toContain(`fake_introspect('${method}')`);
  });
});

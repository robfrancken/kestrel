import type { ConnectionConfig, ConnectionDraft, ImportCandidate } from '@suite/contracts';
import { createMockCoreClient } from '@suite/mock-core/testing';
import type { CoreClient } from '@suite/rpc';
import { describe, expect, it, vi } from 'vitest';

import { summarize, useImportWizard } from '../composables/use-import-wizard';

const draft = (name: string, engine = 'postgres'): ConnectionDraft => ({
  name,
  engine,
  groupId: null,
  color: null,
  environment: 'development',
  safeMode: 'default',
  host: 'h',
  port: null,
  socketPath: null,
  database: null,
  user: null,
  file: engine === 'sqlite' ? '/x.db' : null,
  ssl: { mode: 'prefer', caFile: null, certFile: null, keyFile: null },
  ssh: null,
  options: {},
  secretPolicy: {},
});

const candidate = (key: string, name: string, extra: Partial<ImportCandidate> = {}): ImportCandidate => ({
  key,
  name,
  engine: 'postgres',
  draft: draft(name),
  warnings: [],
  secretsIncluded: false,
  supported: true,
  ...extra,
});

const saved = (id: string, name: string, extra: Partial<ConnectionConfig> = {}): ConnectionConfig => ({
  ...draft(name),
  id,
  order: 0,
  storedSecrets: [],
  createdAt: '',
  updatedAt: '',
  lastUsedAt: null,
  ...extra,
});

describe('summarize', () => {
  it('names imported connections as saved, names the skipped ones, and lists who will ask for a password', () => {
    const items = [
      candidate('a', 'Alpha'),
      candidate('b', 'Beta', { secretsIncluded: true }),
      candidate('c', 'Gamma'),
      candidate('d', 'File', { engine: 'sqlite', draft: draft('File', 'sqlite') }),
      candidate('e', 'Tunnel', { secretsIncluded: true }),
    ];
    const summary = summarize(
      items,
      { imported: ['id-a', 'id-b', 'id-d', 'id-e'], skipped: [{ key: 'c', reason: 'No driver' }] },
      [
        saved('id-a', 'Alpha (imported)'),
        // Its password was dropped (weak secret storage turned it into 'ask').
        saved('id-b', 'Beta', { secretPolicy: { dbPassword: 'ask' } }),
        saved('id-d', 'File', { engine: 'sqlite', file: '/x.db', host: null }),
        // Its database password was stored, but the SSH hop's password wasn't.
        saved('id-e', 'Tunnel', {
          storedSecrets: ['dbPassword'],
          ssh: {
            hops: [{ alias: null, host: 'b', port: null, user: 'u', auth: 'password', keyFile: null }],
          },
        }),
      ],
    );
    expect(summary).toEqual({
      imported: [
        { id: 'id-a', name: 'Alpha (imported)' },
        { id: 'id-b', name: 'Beta' },
        { id: 'id-d', name: 'File' },
        { id: 'id-e', name: 'Tunnel' },
      ],
      skipped: [{ name: 'Gamma', reason: 'No driver' }],
      needPassword: ['Alpha (imported)', 'Beta', 'Tunnel'],
    });
  });

  it('counts a connection with every secret stored as not needing a password', () => {
    const summary = summarize(
      [candidate('a', 'Alpha', { secretsIncluded: true })],
      { imported: ['id-a'], skipped: [] },
      [saved('id-a', 'Alpha', { storedSecrets: ['dbPassword'] })],
    );
    expect(summary.needPassword).toEqual([]);
  });
});

describe('useImportWizard', () => {
  it('detects sources, reads one, preselects what can be imported and walks the steps', async () => {
    const wizard = useImportWizard(createMockCoreClient());
    await wizard.load();
    expect(wizard.sources.value.find((s) => s.source === 'tableplus')).toMatchObject({
      found: true,
      count: 3,
    });

    await wizard.choose('tableplus');
    expect(wizard.step.value).toBe('candidates');
    expect(wizard.selected.value).toEqual(['tp-1', 'tp-2']);
    wizard.toggle('tp-3'); // unsupported: ignored
    wizard.toggle('tp-2');
    expect(wizard.selected.value).toEqual(['tp-1']);

    wizard.next();
    expect(wizard.step.value).toBe('passwords');
    expect(wizard.canImportPasswords.value).toBe(false);
    wizard.next();
    expect(wizard.step.value).toBe('group');
    wizard.back();
    expect(wizard.step.value).toBe('passwords');
  });

  it('imports the selected candidates into a new group and summarizes', async () => {
    const core = createMockCoreClient();
    const onImported = vi.fn(() => Promise.resolve());
    const wizard = useImportWizard(core, { onImported });
    await wizard.load();
    await wizard.choose('tableplus');
    await wizard.runImport();
    expect(onImported).toHaveBeenCalled();
    expect(wizard.step.value).toBe('summary');
    expect(wizard.summary.value?.imported.map((i) => i.name)).toEqual(['Analytics', 'Legacy MySQL']);
    const { groups, connections } = await core.connections.list();
    const group = groups.find((g) => g.name === 'TablePlus');
    expect(connections.filter((c) => c.groupId === group?.id).map((c) => c.name)).toEqual([
      'Analytics',
      'Legacy MySQL',
    ]);
  });

  it('re-reads with secrets before importing when the user opts in, and only for sources that allow it', async () => {
    const read = vi.fn((params: { includeSecrets: boolean }) =>
      Promise.resolve({
        candidates: [candidate('dbeaver::1', 'Warehouse', { secretsIncluded: params.includeSecrets })],
      }),
    );
    const importFn = vi.fn(() => Promise.resolve({ imported: ['id-1'], skipped: [] }));
    const core = {
      connections: {
        list: () =>
          Promise.resolve({
            connections: [saved('id-1', 'Warehouse', { storedSecrets: ['dbPassword'] })],
            groups: [],
          }),
        external: {
          detect: () =>
            Promise.resolve({ sources: [{ source: 'dbeaver', found: true, path: '/x', count: 1 }] }),
          read,
          import: importFn,
        },
      },
    } as unknown as CoreClient;
    const wizard = useImportWizard(core);
    await wizard.load();
    await wizard.choose('dbeaver');
    expect(read).toHaveBeenLastCalledWith({ source: 'dbeaver', includeSecrets: false });
    expect(wizard.canImportPasswords.value).toBe(true);
    wizard.setIncludePasswords(true);
    await wizard.runImport();
    expect(read).toHaveBeenLastCalledWith({ source: 'dbeaver', includeSecrets: true });
    expect(importFn).toHaveBeenCalledWith({
      items: [{ key: 'dbeaver::1', draft: draft('Warehouse') }],
      groupId: null,
    });
    expect(wizard.summary.value?.needPassword).toEqual([]);
  });

  it('reads a chosen file, and shows a read error instead of moving on', async () => {
    const wizard = useImportWizard(createMockCoreClient());
    await wizard.load();
    await wizard.choose('dbeaver', '/somewhere/data-sources.json');
    expect(wizard.step.value).toBe('source');
    expect(wizard.error.value).toMatch(/DBeaver|dbeaver/);
  });
});

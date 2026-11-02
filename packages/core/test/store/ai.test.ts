import path from 'node:path';

import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';

import { createSqliteStore } from '#core/store/sqlite';
import { connection, STORES, useStore } from './fixtures';

// WP 5.16 (plan §3.1.1): the AI switch, its providers, each provider's sealed key and each connection's opt-in, held by
// the core in tables of their own, never in settings or on a connection. A key goes with its provider, an opt-in with
// its connection, and removing the default provider leaves none.

const anthropic = {
  id: 'p1',
  kind: 'anthropic',
  name: 'Anthropic',
  baseUrl: 'https://api.anthropic.com',
  model: '',
} as const;
const ollama = {
  id: 'p2',
  kind: 'openaiCompatible',
  name: 'Ollama',
  baseUrl: 'http://localhost:11434/v1',
  model: 'llama3.1',
} as const;
const sealed = { ciphertext: 'sealed-1', backend: 'keychain' };

describe.each(STORES)('%s store: ai', (_name, make) => {
  const f = useStore(make);

  it('starts off, with no provider, no default and no access', () => {
    expect(f.store.ai.state()).toEqual({ enabled: false, defaultProviderId: null });
    expect(f.store.ai.providers()).toEqual([]);
    expect(f.store.ai.access()).toEqual([]);
  });

  it('keeps the switch', () => {
    f.store.ai.setEnabled(true);
    expect(f.store.ai.state().enabled).toBe(true);
    f.store.ai.setEnabled(false);
    expect(f.store.ai.state().enabled).toBe(false);
  });

  it('adds and replaces providers, in the order they were added, keeping when each was added', () => {
    expect(f.store.ai.saveProvider(anthropic)).toEqual({
      ...anthropic,
      createdAt: '2026-10-02T10:00:00.000Z',
      updatedAt: '2026-10-02T10:00:00.000Z',
    });
    f.store.ai.saveProvider(ollama);
    f.clock.now = '2026-10-02T11:00:00.000Z';
    f.store.ai.saveProvider({ ...anthropic, model: 'claude-sonnet' });
    expect(f.store.ai.providers().map((p) => [p.id, p.model, p.createdAt, p.updatedAt])).toEqual([
      ['p1', 'claude-sonnet', '2026-10-02T10:00:00.000Z', '2026-10-02T11:00:00.000Z'],
      ['p2', 'llama3.1', '2026-10-02T10:00:00.000Z', '2026-10-02T10:00:00.000Z'],
    ]);
    expect(f.store.ai.provider('p2')).toMatchObject(ollama);
    expect(f.store.ai.provider('nope')).toBeNull();
  });

  it('sets and clears the default, refusing a provider that doesn’t exist', () => {
    f.store.ai.saveProvider(anthropic);
    f.store.ai.setDefault('p1');
    expect(f.store.ai.state().defaultProviderId).toBe('p1');
    expect(() => f.store.ai.setDefault('nope')).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
    f.store.ai.setDefault(null);
    expect(f.store.ai.state().defaultProviderId).toBeNull();
  });

  it('keeps a provider’s key apart from it, and refuses a key for a provider that doesn’t exist', () => {
    f.store.ai.saveProvider(anthropic);
    expect(f.store.ai.secret('p1')).toBeNull();
    f.store.ai.setSecret('p1', sealed);
    expect(f.store.ai.secret('p1')).toEqual(sealed);
    expect(JSON.stringify(f.store.ai.providers())).not.toContain('sealed-1');
    expect(() => f.store.ai.setSecret('nope', sealed)).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
    f.store.ai.setSecret('p1', null);
    f.store.ai.setSecret('p1', null);
    expect(f.store.ai.secret('p1')).toBeNull();
  });

  it('removes a provider with its key; removing the default leaves none', () => {
    f.store.ai.saveProvider(anthropic);
    f.store.ai.saveProvider(ollama);
    f.store.ai.setSecret('p1', sealed);
    f.store.ai.setDefault('p1');
    f.store.ai.removeProvider('p1');
    f.store.ai.removeProvider('p1');
    expect(f.store.ai.providers().map((p) => p.id)).toEqual(['p2']);
    expect(f.store.ai.state().defaultProviderId).toBeNull();
    f.store.ai.saveProvider(anthropic);
    expect(f.store.ai.secret('p1')).toBeNull();
  });

  it('sets, replaces and removes a connection’s opt-in, which goes with its connection', () => {
    f.store.connections.save(connection('c2'));
    f.store.connections.save(connection('c1'));
    expect(f.store.ai.setAccess({ connectionId: 'c2', confirmedProtected: false })).toEqual({
      connectionId: 'c2',
      confirmedProtected: false,
      updatedAt: '2026-10-02T10:00:00.000Z',
    });
    f.clock.now = '2026-10-02T11:00:00.000Z';
    f.store.ai.setAccess({ connectionId: 'c1', confirmedProtected: true });
    expect(f.store.ai.access().map((a) => [a.connectionId, a.confirmedProtected, a.updatedAt])).toEqual([
      ['c1', true, '2026-10-02T11:00:00.000Z'],
      ['c2', false, '2026-10-02T10:00:00.000Z'],
    ]);
    expect(() => f.store.ai.setAccess({ connectionId: 'nope', confirmedProtected: false })).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
    f.store.ai.removeAccess('c2');
    f.store.ai.removeAccess('c2');
    expect(f.store.ai.accessFor('c2')).toBeNull();
    f.store.connections.delete('c1');
    expect(f.store.ai.access()).toEqual([]);
    f.store.connections.save(connection('c1'));
    expect(f.store.ai.accessFor('c1')).toBeNull();
  });

  it('fails once the store is closed', () => {
    f.store.close();
    expect(() => f.store.ai.state()).toThrow(/closed/);
    expect(() => f.store.ai.providers()).toThrow(/closed/);
  });
});

describe('sqlite store: ai on disk', () => {
  const f = useStore((options, dir) => createSqliteStore(path.join(dir, 'suite.db'), options));

  it('keeps the switch, the providers, the keys and the access across reopening, the key as ciphertext only', () => {
    f.store.connections.save(connection('c1'));
    f.store.ai.setEnabled(true);
    f.store.ai.saveProvider(anthropic);
    f.store.ai.setDefault('p1');
    f.store.ai.setSecret('p1', sealed);
    f.store.ai.setAccess({ connectionId: 'c1', confirmedProtected: false });
    f.store.close();
    f.store = createSqliteStore(path.join(f.dir, 'suite.db'));
    expect(f.store.ai.state()).toEqual({ enabled: true, defaultProviderId: 'p1' });
    expect(f.store.ai.providers()).toHaveLength(1);
    expect(f.store.ai.secret('p1')).toEqual(sealed);
    expect(f.store.ai.access()).toHaveLength(1);
    f.store.close();
    const db = new Database(path.join(f.dir, 'suite.db'), { readonly: true });
    try {
      expect(db.prepare('SELECT * FROM ai_secrets').all()).toEqual([
        {
          provider_id: 'p1',
          ciphertext: 'sealed-1',
          backend: 'keychain',
          updated_at: '2026-10-02T10:00:00.000Z',
        },
      ]);
      expect(db.prepare('SELECT * FROM ai_providers').all()).toEqual([
        {
          id: 'p1',
          kind: 'anthropic',
          name: 'Anthropic',
          base_url: 'https://api.anthropic.com',
          model: '',
          created_at: '2026-10-02T10:00:00.000Z',
          updated_at: '2026-10-02T10:00:00.000Z',
        },
      ]);
    } finally {
      db.close();
    }
  });
});

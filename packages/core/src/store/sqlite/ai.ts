import { suiteError, type AiProviderKind } from '@suite/contracts';

import type { AiAccessRecord, AiProviderRecord, AppStore } from '../types';
import type { RepoContext } from './context';

// WP 5.16 (plan §3.1.1): the AI switch and default, the providers, each provider's key as ciphertext, and each
// connection's opt-in. Keys go with their provider and opt-ins with their connection (foreign keys); removing the
// default provider leaves none.

interface ProviderRow {
  id: string;
  kind: AiProviderKind;
  name: string;
  base_url: string;
  model: string;
  created_at: string;
  updated_at: string;
}

interface AccessRow {
  connection_id: string;
  confirmed_protected: number;
  updated_at: string;
}

const toProvider = (row: ProviderRow): AiProviderRecord => ({
  id: row.id,
  kind: row.kind,
  name: row.name,
  baseUrl: row.base_url,
  model: row.model,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const toAccess = (row: AccessRow): AiAccessRecord => ({
  connectionId: row.connection_id,
  confirmedProtected: row.confirmed_protected === 1,
  updatedAt: row.updated_at,
});

const noProvider = (id: string) => suiteError('NOT_FOUND', `AI provider ${id} not found`);

export function createAiRepo({ db, now, open }: RepoContext): AppStore['ai'] {
  const state = db.prepare<[], { enabled: number; default_provider_id: string | null }>(
    'SELECT enabled, default_provider_id FROM ai_state WHERE id = 1',
  );
  const setEnabled = db.prepare<[number]>('UPDATE ai_state SET enabled = ? WHERE id = 1');
  const setDefault = db.prepare<[string | null]>('UPDATE ai_state SET default_provider_id = ? WHERE id = 1');
  const providers = db.prepare<[], ProviderRow>('SELECT * FROM ai_providers ORDER BY created_at, rowid');
  const provider = db.prepare<[string], ProviderRow>('SELECT * FROM ai_providers WHERE id = ?');
  const upsertProvider = db.prepare<[string, AiProviderKind, string, string, string, string, string]>(
    `INSERT INTO ai_providers (id, kind, name, base_url, model, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET kind = excluded.kind, name = excluded.name, base_url = excluded.base_url,
       model = excluded.model, updated_at = excluded.updated_at`,
  );
  const removeProvider = db.prepare<[string]>('DELETE FROM ai_providers WHERE id = ?');
  const secret = db.prepare<[string], { ciphertext: string; backend: string }>(
    'SELECT ciphertext, backend FROM ai_secrets WHERE provider_id = ?',
  );
  const putSecret = db.prepare<[string, string, string, string]>(
    'INSERT OR REPLACE INTO ai_secrets (provider_id, ciphertext, backend, updated_at) VALUES (?, ?, ?, ?)',
  );
  const removeSecret = db.prepare<[string]>('DELETE FROM ai_secrets WHERE provider_id = ?');
  const access = db.prepare<[], AccessRow>('SELECT * FROM ai_access ORDER BY connection_id');
  const accessFor = db.prepare<[string], AccessRow>('SELECT * FROM ai_access WHERE connection_id = ?');
  const upsertAccess = db.prepare<[string, number, string, string]>(
    `INSERT INTO ai_access (connection_id, confirmed_protected, updated_at)
     SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM connections WHERE id = ?)
     ON CONFLICT (connection_id) DO UPDATE SET confirmed_protected = excluded.confirmed_protected,
       updated_at = excluded.updated_at`,
  );
  const removeAccess = db.prepare<[string]>('DELETE FROM ai_access WHERE connection_id = ?');

  const requireProvider = (id: string): void => {
    if (!provider.get(id)) throw noProvider(id);
  };

  return {
    state() {
      open();
      const row = state.get();
      return { enabled: row?.enabled === 1, defaultProviderId: row?.default_provider_id ?? null };
    },
    setEnabled(enabled) {
      open();
      setEnabled.run(enabled ? 1 : 0);
    },
    setDefault(providerId) {
      open();
      if (providerId !== null) requireProvider(providerId);
      setDefault.run(providerId);
    },
    providers() {
      open();
      return providers.all().map(toProvider);
    },
    provider(id) {
      open();
      const row = provider.get(id);
      return row ? toProvider(row) : null;
    },
    saveProvider({ id, kind, name, baseUrl, model }) {
      open();
      const at = now();
      upsertProvider.run(id, kind, name, baseUrl, model, at, at);
      return toProvider(provider.get(id) as ProviderRow);
    },
    removeProvider(id) {
      open();
      removeProvider.run(id);
    },
    secret(providerId) {
      open();
      const row = secret.get(providerId);
      return row ? { ciphertext: row.ciphertext, backend: row.backend } : null;
    },
    setSecret(providerId, value) {
      open();
      if (value === null) removeSecret.run(providerId);
      else {
        requireProvider(providerId);
        putSecret.run(providerId, value.ciphertext, value.backend, now());
      }
    },
    access() {
      open();
      return access.all().map(toAccess);
    },
    accessFor(connectionId) {
      open();
      const row = accessFor.get(connectionId);
      return row ? toAccess(row) : null;
    },
    setAccess({ connectionId, confirmedProtected }) {
      open();
      const at = now();
      const { changes } = upsertAccess.run(connectionId, confirmedProtected ? 1 : 0, at, connectionId);
      if (changes === 0) throw suiteError('NOT_FOUND', `Connection ${connectionId} not found`);
      return { connectionId, confirmedProtected, updatedAt: at };
    },
    removeAccess(connectionId) {
      open();
      removeAccess.run(connectionId);
    },
  };
}

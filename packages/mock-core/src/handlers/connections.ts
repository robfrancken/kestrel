import { withBrand } from '@suite/brand';
import {
  ConnectionConfigSchema,
  suiteError,
  type ConnectionConfig,
  type ConnectionDraft,
  type ExternalSource,
  type SecretKey,
} from '@suite/contracts';
import { startupProblems } from '@suite/sql-tools';

import { AWS_PROFILES, cloudTools, KUBE_CONTEXTS, KUBE_NAMESPACES, KUBE_TARGETS } from '../fixtures/cloud';
import { FIXTURE_EXTERNAL, FIXTURE_EXTERNAL_UNAVAILABLE } from '../fixtures/connections';
import { driverInfo, driversFor } from '../fixtures/drivers';
import { asMockEngine, sqlDialect } from '../fixtures/engines';
import {
  closeConnection,
  openConnection,
  refuseCloudProblems,
  sshHopsOf,
  testConnection,
} from '../runtime/connections';
import { defineMockHandlers } from '../runtime/define';
import { connectionFromEnv, envSecrets } from '../runtime/env-connection';
import { endProposal, listProposals } from '../runtime/proposals';
import type { MockState } from '../runtime/state';
import { omit } from '../runtime/omit';
import { removeLinks } from '../runtime/projects';
import { parseConnectionUrl } from '../runtime/urls';

/** Why `source` can't be read in this scenario, or null when it can. */
const unavailable = (mock: MockState, source: ExternalSource): string | null =>
  mock.scenario.name === 'errors' && source === FIXTURE_EXTERNAL_UNAVAILABLE.source
    ? FIXTURE_EXTERNAL_UNAVAILABLE.reason
    : null;

const nextOrder = (mock: MockState, groupId: string | null): number =>
  Math.max(-1, ...[...mock.connections.values()].filter((c) => c.groupId === groupId).map((c) => c.order)) +
  1;

/** Creates or updates a connection from a draft. Secret values are write-only: only their keys are kept. */
function saveDraft(mock: MockState, draft: ConnectionDraft): ConnectionConfig {
  if (!driverInfo(draft.engine, driversFor(mock.scenario)))
    throw suiteError('INVALID_INPUT', `No driver for engine "${draft.engine}"`);
  const existing = draft.id === undefined ? undefined : mock.connections.get(draft.id);
  if (draft.id !== undefined && !existing) throw suiteError('NOT_FOUND', `Connection ${draft.id} not found`);
  if (draft.groupId !== null && !mock.groups.has(draft.groupId))
    throw suiteError('INVALID_INPUT', `Group ${draft.groupId} not found`);
  // 2.55.0, like the core: never with its own hops, and only through a Server saved here.
  sshHopsOf(mock, draft);
  refuseCloudProblems(draft);
  if (draft.startupSql?.trim()) {
    // Like the core: session settings and reads only (database 1.x §7.3). The pre-connect rules that need the OS are the core's.
    const problems = startupProblems(draft.startupSql, sqlDialect(asMockEngine(draft.engine)));
    if (problems.length > 0)
      throw suiteError('INVALID_INPUT', 'Startup SQL may only change session settings or read', {
        data: { field: 'startupSql', problems },
      });
  }
  const { secrets, order } = draft;
  const fields = omit(draft, 'secrets', 'id', 'order');
  const stored = new Set<SecretKey>(existing?.storedSecrets ?? []);
  for (const [key, value] of Object.entries(secrets ?? {}) as [SecretKey, string | null][]) {
    if (value === null) stored.delete(key);
    else stored.add(key);
  }
  const now = mock.iso();
  const config: ConnectionConfig = {
    ...fields,
    id: existing?.id ?? mock.id(),
    order: order ?? existing?.order ?? nextOrder(mock, draft.groupId),
    storedSecrets: [...stored].sort(),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    lastUsedAt: existing?.lastUsedAt ?? null,
  };
  mock.connections.set(config.id, config);
  return structuredClone(config);
}

const EXPORT_FORMAT = 'suite-connections';

export default defineMockHandlers({
  // WP 5.19 (2.45.0): the connection form's cloud pickers, from fixtures.
  'connections.cloud.tools': (_params, { mock }) => ({ tools: cloudTools(mock.scenario) }),
  'connections.cloud.awsProfiles': () => ({ profiles: [...AWS_PROFILES] }),
  'connections.cloud.kubeContexts': () => ({ contexts: structuredClone([...KUBE_CONTEXTS]) }),
  'connections.cloud.kubeNamespaces': () => ({ namespaces: [...KUBE_NAMESPACES], listable: true }),
  'connections.cloud.kubeTargets': () => ({ targets: structuredClone([...KUBE_TARGETS]) }),
  'connections.list': (_params, { mock }) => ({
    connections: [...mock.connections.values()]
      .sort((a, b) => a.order - b.order)
      .map((c) => structuredClone(c)),
    groups: [...mock.groups.values()].sort((a, b) => a.order - b.order).map((g) => structuredClone(g)),
  }),
  'connections.get': ({ id }, { mock }) => structuredClone(mock.connection(id)),
  'connections.save': ({ draft, passwordFrom }, { mock }) => {
    const saved = saveDraft(mock, { ...draft, secrets: envSecrets(mock, draft, passwordFrom) });
    // 2.84.0: saved with an agent's proposed password, the proposal is done.
    if (passwordFrom?.kind === 'proposal') endProposal(mock, passwordFrom.proposalId);
    return saved;
  },
  'connections.delete': ({ id }, { mock, origin }) => {
    mock.connection(id);
    closeConnection(mock, id, origin);
    mock.open.delete(id);
    mock.servers.delete(id);
    mock.connections.delete(id);
    removeLinks(
      mock,
      (link) => link.applet === 'database' && link.kind === 'connection' && link.targetId === id,
    );
  },
  'connections.duplicate': ({ id }, { mock }) => {
    const source = mock.connection(id);
    const now = mock.iso();
    const copy: ConnectionConfig = {
      ...structuredClone(source),
      id: mock.id(),
      name: `${source.name} copy`,
      order: nextOrder(mock, source.groupId),
      createdAt: now,
      updatedAt: now,
      lastUsedAt: null,
    };
    mock.connections.set(copy.id, copy);
    return structuredClone(copy);
  },
  'connections.move': ({ items }, { mock }) => {
    for (const { id, groupId, order } of items) {
      const connection = mock.connections.get(id);
      if (connection) Object.assign(connection, { groupId, order });
    }
  },
  'connections.parseUrl': ({ url }) => {
    const parsed = parseConnectionUrl(url);
    return {
      ...parsed,
      draft: omit(parsed.draft, 'startupSql', 'preConnect', 'tunnel', 'auth', 'sshServerId'),
    };
  },
  'connections.exportFile': ({ ids, filePath }, { mock }) => {
    const connections = ids.map((id) =>
      omit(mock.connection(id), 'storedSecrets', 'startupSql', 'preConnect', 'tunnel', 'auth'),
    );
    mock.files.set(filePath, JSON.stringify({ format: EXPORT_FORMAT, version: 1, connections }, null, 2));
    return { count: connections.length };
  },
  'connections.importFile': ({ filePath }, { mock }) => {
    const text = mock.files.get(filePath);
    if (text === undefined)
      throw suiteError('NOT_FOUND', `No file at ${filePath}`, {
        hint: 'The mock core only reads files it exported itself.',
      });
    const parsed = JSON.parse(text) as { format?: unknown; connections?: unknown[] };
    if (parsed.format !== EXPORT_FORMAT)
      throw suiteError('INVALID_INPUT', withBrand('Not a {brand} connections file'));
    const imported: string[] = [];
    const skipped: { name: string; reason: string }[] = [];
    for (const raw of parsed.connections ?? []) {
      const config = ConnectionConfigSchema.omit({ storedSecrets: true }).safeParse(raw);
      if (!config.success) {
        skipped.push({
          name:
            typeof (raw as { name?: unknown } | null)?.name === 'string'
              ? (raw as { name: string }).name
              : '?',
          reason: 'Unreadable entry',
        });
        continue;
      }
      // No startup SQL, pre-connect command, cloud tunnel or cloud sign-in is importable (database 1.x §7.3, WP 4.1).
      const draft = omit(
        config.data,
        'id',
        'order',
        'createdAt',
        'updatedAt',
        'lastUsedAt',
        'startupSql',
        'preConnect',
        'tunnel',
        'auth',
      );
      try {
        imported.push(
          saveDraft(mock, {
            ...draft,
            groupId: draft.groupId !== null && mock.groups.has(draft.groupId) ? draft.groupId : null,
          }).id,
        );
      } catch (error) {
        skipped.push({ name: draft.name, reason: (error as Error).message });
      }
    }
    return { imported, skipped };
  },
  'connections.test': ({ draft, passwordFrom }, { mock, origin, signal }) =>
    testConnection(mock, { ...draft, secrets: envSecrets(mock, draft, passwordFrom) }, origin, signal),
  // B7 (2.72.0): the connection form filled from a seeded site's `.env` fixture (runtime/env-connection.ts).
  // 2.84.0: a Project's root `.env` is UNSUPPORTED until its build gives the mock fixtures for it.
  'connections.fromEnv': (params, { mock }) => {
    if (!('siteId' in params))
      throw suiteError('UNSUPPORTED', "A connection from a Project's .env is not in this mock yet");
    return connectionFromEnv(mock, params.siteId);
  },
  // 2.84.0: connections agents proposed; the `agent-proposal` scenario starts with one (runtime/proposals.ts).
  'connections.proposals.list': (_params, { mock }) => listProposals(mock),
  'connections.proposals.dismiss': ({ id }, { mock }) => endProposal(mock, id),
  'connections.open': ({ id }, { mock, origin, signal }) => openConnection(mock, id, origin, signal),
  'connections.close': ({ id }, { mock, origin }) => closeConnection(mock, id, origin),
  'connections.state': ({ id }, { mock }) => {
    mock.connection(id);
    const open = mock.open.get(id);
    return { state: open?.state ?? 'closed', error: open?.error ?? null };
  },
  'connections.external.detect': (_, { mock }) => ({
    sources: (
      Object.entries(FIXTURE_EXTERNAL) as [ExternalSource, (typeof FIXTURE_EXTERNAL)[ExternalSource]][]
    ).map(([source, { status, path, candidates }]) => {
      const reason = unavailable(mock, source);
      if (reason !== null) return { source, status: 'unavailable', found: true, path, count: null, reason };
      return {
        source,
        status,
        found: status === 'found' || status === 'unavailable',
        path,
        count: status === 'found' ? candidates.length : null,
      };
    }),
  }),
  // Like the core: a source is read from where it usually is only when detection found it there; a chosen file is
  // read for any source the fixture holds connections for.
  'connections.external.read': ({ source, path }, { mock }) => {
    const reason = path === undefined ? unavailable(mock, source) : null;
    if (reason !== null) throw suiteError('TIMEOUT', reason, { retryable: true });
    const found = FIXTURE_EXTERNAL[source];
    if (path === undefined ? found.status !== 'found' : found.candidates.length === 0)
      throw suiteError('NOT_FOUND', `No ${source} connections were found on this computer`);
    return {
      candidates: structuredClone(found.candidates).map((c) => ({
        ...c,
        draft: omit(c.draft, 'startupSql', 'preConnect', 'tunnel', 'auth'),
      })),
    };
  },
  'connections.external.import': ({ items, groupId }, { mock }) => {
    if (groupId !== null && !mock.groups.has(groupId))
      throw suiteError('INVALID_INPUT', `Group ${groupId} not found`);
    // Like the core: a new group named after each source (unless one is chosen), " (imported)" on taken names.
    const labels: Record<ExternalSource, string> = {
      tableplus: 'TablePlus',
      dbeaver: 'DBeaver',
      beekeeper: 'Beekeeper Studio',
      sequelAce: 'Sequel Ace',
    };
    const uniqueName = (names: Set<string>, name: string): string => {
      let candidate = name;
      for (let n = 1; names.has(candidate); n++)
        candidate = n === 1 ? `${name} (imported)` : `${name} (imported ${n})`;
      return candidate;
    };
    const taken = new Set([...mock.connections.values()].map((c) => c.name));
    const roots = new Map<ExternalSource, string>();
    const root = (source: ExternalSource): string => {
      const existing = roots.get(source);
      if (existing !== undefined) return existing;
      const top = [...mock.groups.values()].filter((g) => g.parentId === null);
      const group = {
        id: mock.id(),
        name: uniqueName(new Set(top.map((g) => g.name)), labels[source]),
        parentId: null,
        order: Math.max(-1, ...top.map((g) => g.order)) + 1,
        collapsed: false,
      };
      mock.groups.set(group.id, group);
      roots.set(source, group.id);
      return group.id;
    };
    const imported: string[] = [];
    const skipped: { key: string; reason: string }[] = [];
    for (const { key, draft } of items) {
      const source = (Object.keys(FIXTURE_EXTERNAL) as ExternalSource[]).find((s) =>
        FIXTURE_EXTERNAL[s].candidates.some((c) => c.key === key),
      );
      if (source === undefined) {
        skipped.push({ key, reason: 'This connection was not read from another app' });
        continue;
      }
      if (!driverInfo(draft.engine, driversFor(mock.scenario))) {
        skipped.push({ key, reason: `${draft.engine} connections are not supported` });
        continue;
      }
      try {
        const name = uniqueName(taken, draft.name);
        const fields = omit(draft, 'id', 'order', 'startupSql', 'preConnect', 'tunnel', 'auth');
        imported.push(saveDraft(mock, { ...fields, name, groupId: groupId ?? root(source) }).id);
        taken.add(name);
      } catch (error) {
        skipped.push({ key, reason: (error as Error).message });
      }
    }
    return { imported, skipped };
  },
});

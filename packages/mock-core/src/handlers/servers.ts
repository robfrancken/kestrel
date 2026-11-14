import { suiteError, type Server, type ServerDraft, type ServerUse } from '@suite/contracts';

import { defineMockHandlers } from '../runtime/define';
import { sleep } from '../runtime/latency';
import type { MockState } from '../runtime/state';

// servers.* (suite integration design §4.2, §4.6). Secret values never reach the mock: it records only which are stored.

function server(mock: MockState, id: string): Server {
  const found = mock.savedServers.get(id);
  if (!found) throw suiteError('NOT_FOUND', `Server ${id} not found`);
  return found;
}

function save(mock: MockState, id: string, draft: ServerDraft, reason: 'created' | 'updated'): Server {
  const saved: Server = { ...structuredClone(draft), id };
  mock.savedServers.set(id, saved);
  // Secrets of jump hosts that are gone go with them.
  const keys = mock.serverSecretsSet.get(id) ?? new Set();
  for (const key of keys) {
    const hop = /^hop\w+:(\d+)$/.exec(key)?.[1];
    if (hop !== undefined && Number(hop) >= draft.jumpHosts.length) keys.delete(key);
  }
  mock.persist('servers');
  mock.events.broadcast('servers.changed', { serverId: id, reason });
  return structuredClone(saved);
}

export default defineMockHandlers({
  'servers.list': (_params, { mock }) =>
    [...mock.savedServers.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((s) => structuredClone(s)),
  'servers.get': ({ id }, { mock }) => structuredClone(server(mock, id)),
  'servers.create': ({ draft }, { mock }) => save(mock, mock.id(), draft, 'created'),
  'servers.update': ({ id, draft }, { mock }) => {
    server(mock, id);
    return save(mock, id, draft, 'updated');
  },
  'servers.remove': ({ id }, { mock }) => {
    const { name } = server(mock, id);
    const uses: ServerUse[] = [
      ...mock.projectLinks
        .filter((link) => link.applet === 'shared' && link.kind === 'server' && link.targetId === id)
        .map((link) => ({
          kind: 'projectLink' as const,
          projectId: link.projectId,
          projectName: mock.projectRecords.get(link.projectId)?.name ?? link.projectId,
          environmentKey: link.environmentKey,
        })),
      // 2.56.0: the connections that tunnel through it.
      ...[...mock.connections.values()]
        .filter((connection) => connection.sshServerId === id)
        .map((connection) => ({
          kind: 'connection' as const,
          connectionId: connection.id,
          connectionName: connection.name,
        })),
    ];
    if (uses.length > 0)
      throw suiteError('SERVER_IN_USE', `Server ${name} is still in use`, {
        hint: 'Unlink it from these Projects and connections first.',
        data: { uses },
      });
    mock.savedServers.delete(id);
    mock.serverSecretsSet.delete(id);
    mock.persist('servers');
    mock.events.broadcast('servers.changed', { serverId: id, reason: 'removed' });
  },
  'servers.test': async ({ id }, { mock, origin, signal }) => {
    const target = server(mock, id);
    const stored = mock.serverSecretsSet.get(id) ?? new Set();
    if (target.auth === 'password' && !stored.has('password')) {
      const answer = await mock.prompts.ask<'secret'>(
        origin,
        {
          kind: 'secret',
          connectionId: null,
          serverId: id,
          secret: 'password',
          label: `Password for ${target.user}@${target.host}`,
          canRemember: target.secretPolicy === 'store',
        },
        signal,
      );
      if (answer.value === null) throw suiteError('PROMPT_CANCELLED', 'No password entered');
      if (answer.remember && target.secretPolicy === 'store') {
        mock.serverSecretsSet.set(id, stored.add('password'));
        mock.persist('servers');
      }
    }
    const roundTripMs = mock.scenario.latency(mock.rng) + 5 + Math.floor(mock.rng() * 40);
    await sleep(roundTripMs, signal);
    if (Object.keys(mock.scenario.connectFailures).length > 0)
      throw suiteError(
        'SSH_AUTH_FAILED',
        `All configured authentication methods failed for ${target.user}@${target.host}`,
        { hint: 'Check that your SSH agent holds the key for this Server.' },
      );
    return { ok: true, roundTripMs, hops: target.jumpHosts.length + 1 };
  },
});

import { suiteError, type ConnectionProposal } from '@suite/contracts';

import { PROJECT_IDS } from '../fixtures/projects';
import type { MockState } from './state';

// 2.84.0 in the mock: connections agents proposed over MCP. The mock has no bridge, so none arrive; the
// `agent-proposal` scenario starts with one waiting (claude-code's, for shop's Local environment), its password a
// placeholder the mock never shows. A save with it ends it, and so does a dismiss.

const states = new WeakMap<MockState, Map<string, ConnectionProposal>>();

/** The scenario's waiting proposal. */
function seed(): ConnectionProposal {
  return {
    id: 'prop_migrationexplorer',
    client: 'claude-code',
    createdAt: '2026-12-27T08:00:00.000Z',
    draft: {
      name: 'migrationexplorer',
      engine: 'mysql',
      groupId: null,
      color: null,
      environment: 'local',
      safeMode: 'default',
      host: '127.0.0.1',
      port: 3306,
      socketPath: null,
      database: 'migrationexplorer',
      user: 'root',
      file: null,
      ssl: { mode: 'prefer', caFile: null, certFile: null, keyFile: null },
      ssh: null,
      options: {},
      secretPolicy: {},
    },
    hasPassword: true,
    link: { projectId: PROJECT_IDS.shop, environmentKey: 'local', tag: 'local' },
  };
}

function stateOf(mock: MockState): Map<string, ConnectionProposal> {
  let state = states.get(mock);
  if (!state) {
    state = new Map(mock.scenario.proposals ? [seed()].map((one) => [one.id, one]) : []);
    states.set(mock, state);
  }
  return state;
}

/** Newest first, no secret. */
export const listProposals = (mock: MockState): ConnectionProposal[] =>
  [...stateOf(mock).values()].reverse().map((proposal) => structuredClone(proposal));

/** Ends a proposal (dismissed or saved); one that's gone already does nothing. */
export function endProposal(mock: MockState, id: string): void {
  if (stateOf(mock).delete(id)) mock.events.broadcast('connections.proposals.changed', {});
}

/** A proposal's password, as the placeholder the mock never shows: INVALID_INPUT `proposalGone` once it's gone. */
export function proposalPassword(mock: MockState, id: string): string {
  if (stateOf(mock).get(id)?.hasPassword !== true)
    throw suiteError('INVALID_INPUT', 'That suggestion is gone: type the password', {
      data: { reason: 'proposalGone' },
    });
  return 'from-agent';
}

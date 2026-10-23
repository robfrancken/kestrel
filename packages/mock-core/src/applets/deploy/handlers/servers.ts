import { defineMockHandlers } from '#mock-core/runtime/define';
import { managedState, probe } from '../machine';

// The Server page's reads (deploy Phase 2 plan §3.2, §3.3): the fake Server's probe, and what it manages with drift.

export default defineMockHandlers({
  'deploy.servers.probe': ({ serverId }, { mock }) => probe(mock, serverId),
  'deploy.servers.state': ({ serverId }, { mock }) => managedState(mock, serverId),
});

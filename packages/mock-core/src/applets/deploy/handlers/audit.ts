import { defineMockHandlers } from '#mock-core/runtime/define';
import { lastAudit, runAudit } from '../audit';

// The read-only audit (deploy Phase 4 plan §3.3): findings from the fake Server, which it never changes.

export default defineMockHandlers({
  'deploy.audit.run': ({ serverId }, { mock }) => runAudit(mock, serverId),
  'deploy.audit.last': ({ serverId }, { mock }) => lastAudit(mock, serverId),
});

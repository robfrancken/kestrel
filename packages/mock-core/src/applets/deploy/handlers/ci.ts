import { defineMockHandlers } from '#mock-core/runtime/define';
import { applyCi, ciStatus, discardCi, planCi, writeWorkflow } from '../ci';

// Push-to-deploy (deploy Phase 4 plan §3.6): one approval for the script, the key line and the workflow; the private
// key goes to main's clipboard (nowhere, in the mock), and the workflow file only on deploy.ci.writeWorkflow.

export default defineMockHandlers({
  'deploy.ci.status': (params, { mock }) => ciStatus(mock, params),
  'deploy.ci.plan': (params, { mock }) => planCi(mock, params),
  'deploy.ci.apply': (params, { mock, origin, signal }) => applyCi(mock, params, origin, signal),
  'deploy.ci.discard': ({ planId }, { mock }) => discardCi(mock, planId),
  'deploy.ci.writeWorkflow': (params, { mock }) => writeWorkflow(mock, params),
});

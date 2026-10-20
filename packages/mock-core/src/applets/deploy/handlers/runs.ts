import { defineMockHandlers } from '#mock-core/runtime/define';
import { getRun, listRuns, runLog, watchRun } from '../queries';
import { approveDeploy, cancelDeploy, refreshPlan, startDeploy, startRollback } from '../runs';

// Deploys, rollbacks and their runs (deploy applet design §3.4–§3.8): step and output events go to the window that
// started the run and the windows watching it; deploy.run.changed goes to every window.

export default defineMockHandlers({
  'deploy.start': (params, { mock, origin }) => startDeploy(mock, params, origin),
  'deploy.rollback': (params, { mock, origin }) => startRollback(mock, params, origin),
  'deploy.approve': ({ deployId }, { mock, origin, signal }) => approveDeploy(mock, deployId, origin, signal),
  'deploy.refreshPlan': ({ deployId }, { mock }) => refreshPlan(mock, deployId),
  'deploy.cancel': ({ deployId }, { mock }) => cancelDeploy(mock, deployId),
  'deploy.runs.list': (params, { mock }) => listRuns(mock, params),
  'deploy.runs.get': ({ deployId }, { mock }) => getRun(mock, deployId),
  'deploy.runs.watch': ({ deployId }, { mock, origin }) => watchRun(mock, deployId, origin, true),
  'deploy.runs.unwatch': ({ deployId }, { mock, origin }) => watchRun(mock, deployId, origin, false),
  'deploy.runs.log': ({ deployId, offset }, { mock }) => runLog(mock, deployId, offset),
});

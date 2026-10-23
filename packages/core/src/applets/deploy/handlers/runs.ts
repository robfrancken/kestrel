import { defineHandlers } from '#core/server/handlers';
import { notImplemented } from '#core/services';
import { deployService } from '../service';

// Deploys, rollbacks and their runs (deploy applet design §3.4–§3.8). A run's progress arrives as deploy.run.changed,
// deploy.run.step and deploy.run.output; a declined approval rejects PROMPT_CANCELLED and leaves the run waiting.
// Deploy Phase 2 plan §3.7: undoing or returning to a deploy on every Server lands in WP 15.9c (Phase 2 PR 4). The
// recent runs across Projects are for Home (§3.9).

const runs = (services: Parameters<typeof deployService>[0]) => deployService(services).runs;

export default defineHandlers({
  'deploy.start': (params, { services, origin, signal }) => runs(services).start(params, origin, signal),
  'deploy.rollback': ({ projectId, environmentKey, releaseId }, { services, origin, signal }) => {
    if (releaseId === undefined) throw notImplemented('Rolling back to a deploy', '15.9c');
    return runs(services).rollback({ projectId, environmentKey, releaseId }, origin, signal);
  },
  'deploy.approve': (params, { services, origin, signal }) => runs(services).approve(params, origin, signal),
  'deploy.refreshPlan': ({ deployId }, { services, origin }) => runs(services).refreshPlan(deployId, origin),
  'deploy.cancel': ({ deployId }, { services, origin }) => runs(services).cancel(deployId, origin),
  'deploy.runs.list': (params, { services }) => runs(services).list(params),
  'deploy.runs.get': ({ deployId }, { services, origin }) => runs(services).get(deployId, origin),
  'deploy.runs.watch': ({ deployId }, { services, origin }) => runs(services).watch(deployId, origin, true),
  'deploy.runs.unwatch': ({ deployId }, { services, origin }) =>
    runs(services).watch(deployId, origin, false),
  'deploy.runs.log': ({ deployId, offset, serverId }, { services, origin }) =>
    runs(services).log(deployId, offset, origin, serverId),
  'deploy.runs.recent': ({ limit }, { services }) => runs(services).recent(limit),
});

import { activityDeps } from '../activity/methods';
import { planRunning } from '../activity/running';
import { exportPlan } from '../explain/export';
import { explainDeps, planStatement } from '../explain/plan';
import { pathGrantsOf } from '../files';
import { defineHandlers } from '../server/handlers';

// explain.* (WP 4.1, WP 5.9 plan §2): explain.plan gates and plans one statement on the tab's session; explain.export
// writes only the save dialog's path. explain.running (WP 5.10 plan §2.8) plans the statement another session runs.

export default defineHandlers({
  'explain.plan': (params, { services, signal }) => planStatement(explainDeps(services), params, signal),
  'explain.export': async ({ path, format, data }, { services }) =>
    exportPlan(await pathGrantsOf(services).require(path, 'write'), format, data),
  'explain.running': (params, { services, signal }) => planRunning(activityDeps(services), params, signal),
});

import { exportPlan } from '../explain/export';
import { planStatement, type ExplainDeps } from '../explain/plan';
import { pathGrantsOf } from '../files';
import { runtimeInternals } from '../runtime/internals';
import { defineHandlers, pendingHandlers } from '../server/handlers';
import type { CoreServices } from '../services';

// explain.* (WP 4.1, WP 5.9 plan §2): explain.plan gates and plans one statement on the tab's session; explain.export
// writes only the save dialog's path. explain.running stays a stub until WP 5.10.

function explainDeps(services: CoreServices): ExplainDeps {
  const { connections, protection } = runtimeInternals(services);
  return { safety: services.safety, store: services.store, logger: services.logger, connections, protection };
}

export default defineHandlers({
  'explain.plan': (params, { services, signal }) => planStatement(explainDeps(services), params, signal),
  'explain.export': async ({ path, format, data }, { services }) =>
    exportPlan(await pathGrantsOf(services).require(path, 'write'), format, data),
  ...pendingHandlers('5.10', ['explain.running']),
});

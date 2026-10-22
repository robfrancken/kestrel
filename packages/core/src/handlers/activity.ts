import { killProcess } from '../activity/kill';
import { listProcesses } from '../activity/list';
import { activityDeps } from '../activity/methods';
import { listLocks, serverStatus, serverVariables } from '../activity/server';
import { defineHandlers } from '../server/handlers';

// activity.* (WP 4.1, WP 5.10 plan §2.3–§2.6): the server's sessions, locks, status and variables, read on the
// connection's meta session; and kill, gated under the `admin` safety origin and run on a connection of its own.

export default defineHandlers({
  'activity.list': (params, { services, signal }) => listProcesses(activityDeps(services), params, signal),
  'activity.locks': (params, { services, signal }) => listLocks(activityDeps(services), params, signal),
  'activity.kill': (params, { services, signal }) => killProcess(activityDeps(services), params, signal),
  'activity.status': (params, { services, signal }) => serverStatus(activityDeps(services), params, signal),
  'activity.variables': (params, { services, signal }) =>
    serverVariables(activityDeps(services), params, signal),
});

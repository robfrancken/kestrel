import { defineHandlers } from '#core/server/handlers';
import { monitorWatcher } from '../instance';

// Monitor applet design §4.10, MON-35–MON-37 (WP 16.20): the watcher, {applet.deploy}'s `monitorWatcher` change set,
// planned, approved and applied as one, and its channels, whose addresses are taken write-only: no answer holds one.
export default defineHandlers({
  'monitor.watcher.get': ({ serverId }, { services, origin, signal }) =>
    monitorWatcher(services).get(serverId, origin, signal),
  'monitor.watcher.plan': ({ serverId, channels }, { services, origin, signal }) =>
    monitorWatcher(services).plan(serverId, channels, origin, signal),
  'monitor.watcher.remove': ({ serverId }, { services, origin, signal }) =>
    monitorWatcher(services).remove(serverId, origin, signal),
  'monitor.watcher.apply': ({ planId, hash }, { services, origin, signal }) =>
    monitorWatcher(services).apply(planId, hash, origin, signal),
  'monitor.channels.setWebhook': ({ serverId, format, secret }, { services }) =>
    monitorWatcher(services).setWebhook(serverId, format, secret),
  'monitor.channels.setEmail': ({ serverId, secret }, { services }) =>
    monitorWatcher(services).setEmail(serverId, secret),
  'monitor.channels.clear': ({ serverId, channel }, { services }) => {
    monitorWatcher(services).clear(serverId, channel);
  },
});

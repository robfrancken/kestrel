import { defineMockHandlers } from '#mock-core/runtime/define';
import { applyPlan, clearChannel, planWatcher, setEmail, setWebhook, watcherView } from '../upkeep';

// monitor.watcher.* and monitor.channels.* in the mock (monitor applet design §4.10, MON-35–MON-37; 2.61.0): the
// watcher planned and applied as a change set, and its channels taken write-only: the mock keeps the webhook's host
// and format, and whether an e-mail address is set, never the address itself.

export default defineMockHandlers({
  'monitor.watcher.get': ({ serverId }, { mock }) => watcherView(mock, serverId),
  'monitor.watcher.plan': ({ serverId, channels }, { mock }) => planWatcher(mock, serverId, channels),
  'monitor.watcher.remove': ({ serverId }, { mock }) => planWatcher(mock, serverId, null),
  'monitor.watcher.apply': (params, { mock, origin, signal }) => applyPlan(mock, params, origin, signal),
  'monitor.channels.setWebhook': ({ serverId, secret, format }, { mock }) =>
    setWebhook(mock, serverId, secret, format),
  'monitor.channels.setEmail': ({ serverId }, { mock }) => setEmail(mock, serverId),
  'monitor.channels.clear': ({ serverId, channel }, { mock }) => clearChannel(mock, serverId, channel),
});

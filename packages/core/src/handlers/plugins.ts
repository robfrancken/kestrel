import { registryOf } from '../plugins/registry';
import { defineHandlers, pendingHandlers } from '../server/handlers';

// plugins.* (WP 5.2, 2.48.0): the driver registry, installs behind main's trust prompt, rollback and uninstall.
// plugins.index serves the registry's signed list (PR 4): it fetches only with `stale` or `always`. The installs arrive
// with PR 7; until then those methods answer UNSUPPORTED.

export default defineHandlers({
  'plugins.index': ({ refresh }, { services, signal }) => registryOf(services).index(refresh, signal),
  ...pendingHandlers('5.2', [
    'plugins.installed',
    'plugins.install',
    'plugins.installFile',
    'plugins.cancelInstall',
    'plugins.rollback',
    'plugins.uninstall',
  ]),
});

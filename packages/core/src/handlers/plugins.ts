import { suiteError } from '@suite/contracts';

import { pluginServiceOf, type PluginService } from '../plugins';
import { registryOf } from '../plugins/registry';
import type { CoreServices } from '../services';
import { defineHandlers } from '../server/handlers';

// plugins.* (WP 5.2, 2.48.0): the driver registry's signed list (PR 4), installs behind main's trust prompt, rollback
// and uninstall (PR 7, plugins/service.ts). A fetched list may revoke an installed version: its driver is discovered
// again, so the version stops and is listed `revoked`.

const plugins = (services: CoreServices): PluginService => {
  const service = pluginServiceOf(services);
  if (!service) throw suiteError('UNSUPPORTED', 'Drivers can’t be installed in this core');
  return service;
};

export default defineHandlers({
  'plugins.index': async ({ refresh }, { services, signal }) => {
    const index = await registryOf(services).index(refresh, signal);
    if (refresh !== 'never') await pluginServiceOf(services)?.refresh();
    return index;
  },
  'plugins.installed': (_params, { services }) => plugins(services).installed(),
  'plugins.install': ({ id, version, windowId }, { services }) =>
    plugins(services).install({ id, version, windowId }),
  'plugins.installFile': ({ path, windowId }, { services }) =>
    plugins(services).installFile({ path, windowId }),
  'plugins.cancelInstall': ({ installId }, { services }) => (
    plugins(services).cancelInstall(installId),
    null
  ),
  'plugins.rollback': async ({ id }, { services }) => (await plugins(services).rollback(id), null),
  'plugins.uninstall': async ({ id }, { services }) => (await plugins(services).uninstall(id), null),
});

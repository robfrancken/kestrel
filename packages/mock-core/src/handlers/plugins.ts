import { suiteError } from '@suite/contracts';

import { defineMockHandlers } from '../runtime/define';
import {
  installedPlugins,
  installPlugin,
  pluginIndex,
  rollbackPlugin,
  uninstallPlugin,
} from '../runtime/plugins';

// plugins.* (WP 5.2, 2.48.0): the driver registry, installed drivers, installs with progress, rollback and uninstall.

export default defineMockHandlers({
  'plugins.index': (_params, { mock }) => pluginIndex(mock),
  'plugins.installed': (_params, { mock }) => installedPlugins(mock),
  'plugins.install': (params, { mock }) => ({ installId: installPlugin(mock, params) }),
  // The mock has no open dialog, so no file is ever chosen (grant `plugin`).
  'plugins.installFile': () => {
    throw suiteError('INVALID_INPUT', 'Choose the driver file in the open dialog first', {
      data: { reason: 'notChosen' },
    });
  },
  // Installs finish at once in the mock: there is nothing left to cancel.
  'plugins.cancelInstall': () => null,
  'plugins.rollback': ({ id }, { mock }) => rollbackPlugin(mock, id),
  'plugins.uninstall': ({ id }, { mock }) => uninstallPlugin(mock, id),
});

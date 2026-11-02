import { defineHandlers, pendingHandlers } from '../server/handlers';

// plugins.* (WP 5.2, 2.48.0): the driver registry, installs behind main's trust prompt, rollback and uninstall. The
// registry arrives with WP 5.2 PR 4 and the installs with PR 7; until then each method answers UNSUPPORTED.

export default defineHandlers(
  pendingHandlers('5.2', [
    'plugins.index',
    'plugins.installed',
    'plugins.install',
    'plugins.installFile',
    'plugins.cancelInstall',
    'plugins.rollback',
    'plugins.uninstall',
  ]),
);

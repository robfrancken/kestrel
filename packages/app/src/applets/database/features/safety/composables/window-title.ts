import { watchEffect } from 'vue';

import type { ShellPlatform } from '../../../../../platform';
import { useConnectionsStore } from '../../../../../shell/stores/connections';
import { DATABASE_APPLET, useWorkspaceStore } from '../../../../../shell/stores/workspace';
import type { FeatureContext } from '../../../../../shell/types';

// The window title names the connection and says " — production" or " (read-only)" (WP 2.6 item 3, SAFE-4). It
// follows the active applet and connection and the `safety.level` context key.

/** The shell hands features its full platform; `setTitle` isn't part of the frozen PlatformService (02 §9.3). */
const canSetTitle = (platform: FeatureContext['platform']): platform is ShellPlatform =>
  typeof (platform as Partial<ShellPlatform>).setTitle === 'function';

export function windowTitle(ctx: FeatureContext): string {
  const t = (key: string, params?: Record<string, unknown>): string => ctx.i18n.t(key, params);
  const workspace = useWorkspaceStore();
  if (workspace.activeApplet !== DATABASE_APPLET) return t('safety.title.suite');
  const product = t('safety.title.product');
  const config = useConnectionsStore().active;
  if (!config) return product;
  let title = t('safety.title.connection', { connection: config.name, product });
  if (config.environment === 'production') title = t('safety.title.production', { title });
  if (ctx.context.get('safety.level') === 'readOnly') title = t('safety.title.readOnly', { title });
  return title;
}

export function watchWindowTitle(ctx: FeatureContext): () => void {
  const platform = ctx.platform;
  if (!canSetTitle(platform)) return () => undefined;
  let last: string | null = null;
  return watchEffect(() => {
    const title = windowTitle(ctx);
    if (title === last) return;
    last = title;
    platform.setTitle(title);
  });
}

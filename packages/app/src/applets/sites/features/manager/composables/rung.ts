import type { SiteCheck } from '@suite/contracts';

import { useHealthStore } from '../stores/health';
import { useManagedStore } from '../stores/managed';
import { manager } from './context';
import { rungAction } from './health';

/**
 * A ladder rung's one action, as the Overview and simple mode both offer it (local sites design §10.4): a managed
 * install through the runtimes' confirmation, the core's fix, or the command an empty APP_KEY needs, copied.
 */
export async function actOnRung(siteId: string, check: SiteCheck): Promise<void> {
  const action = rungAction(check);
  const install = check.values['install'];
  if (
    action?.kind === 'fix' &&
    (action.action === 'installPhp' || action.action === 'installNode') &&
    typeof install === 'string'
  )
    await useManagedStore().ask(action.action === 'installPhp' ? 'php' : 'node', install);
  else if (action?.kind === 'fix') await useHealthStore().fix(siteId, action.action);
  else if (action?.kind === 'copy') {
    const ctx = manager();
    await ctx.platform.clipboard.writeText(action.text);
    ctx.toasts.show({ kind: 'success', title: ctx.i18n.t('sites.health.copied') });
  }
}

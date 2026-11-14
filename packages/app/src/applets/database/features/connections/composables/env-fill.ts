import { toSuiteError } from '@suite/contracts';

import { errorText } from '#app/shared/error-text';
import type { FeatureContext } from '#app/shell/types';
import { useConnectionsUiStore } from '../stores/ui';

// B7: the connection form filled from a site's `.env`. The core reads the file (connections.fromEnv) and keeps the
// password; the form shows "From .env" in its place and never saves by itself. A refusal (no `.env`, no database, a
// driver it can't connect to, an SQLite file outside the folder) says why in a toast.

export async function fillFromEnv(
  ctx: Pick<FeatureContext, 'core' | 'toasts' | 'i18n'>,
  siteId: string,
): Promise<void> {
  let filled: Awaited<ReturnType<FeatureContext['core']['connections']['fromEnv']>>;
  try {
    filled = await ctx.core.connections.fromEnv({ siteId });
  } catch (error) {
    ctx.toasts.show({
      kind: 'error',
      title: ctx.i18n.t('connections.env.failed'),
      reason: errorText(toSuiteError(error), ctx.i18n),
    });
    return;
  }
  const { draft, ...form } = filled;
  useConnectionsUiStore().openForm({
    connectionId: null,
    groupId: null,
    initial: draft,
    fromEnv: { siteId, siteName: draft.name, form },
  });
}

import { toSuiteError } from '@suite/contracts';

import { errorText } from '#app/shared/error-text';
import type { FeatureContext } from '#app/shell/types';
import { useConnectionsUiStore } from '../stores/ui';

// B7: the connection form filled from a site's `.env`, or (2.84.0) a Project's root `.env`. The core reads the file
// (connections.fromEnv) and keeps the password; the form shows "From .env" in its place and never saves by itself. A
// refusal (no `.env`, no database, a driver it can't connect to, an SQLite file outside the folder) says why in a toast.

/** Whose `.env` fills the form: a site's, or a Project's root. */
export type EnvSource = { siteId: string } | { projectId: string };

export async function fillFromEnv(
  ctx: Pick<FeatureContext, 'core' | 'toasts' | 'i18n'>,
  source: EnvSource,
): Promise<void> {
  let filled: Awaited<ReturnType<FeatureContext['core']['connections']['fromEnv']>>;
  try {
    filled = await ctx.core.connections.fromEnv(source);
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
    fromEnv: { source, siteName: draft.name, form },
  });
}

import { toSuiteError } from '@suite/contracts';

import { useConnectionsStore } from '../../../../../shell/stores/connections';
import type { FeatureContext } from '../../../../../shell/types';
import { blankDraft } from '../stores/draft';
import { useConnectionsUiStore } from '../stores/ui';
import { openConnection } from './open';

// Quick connect (WP 1.11 scope item 7, CONN-10): a connection URL opens the form with an unsaved draft, which
// connects once the user confirms; a SQLite file opens its saved connection, or a new one for it (opening a local
// file is the confirmation). The shell also calls this for URLs and files the OS hands the app.

const baseName = (path: string): string => path.split(/[\\/]/).pop() || path;

export async function quickConnect(ctx: FeatureContext, url?: string): Promise<void> {
  const t = (key: string): string => ctx.i18n.t(key);
  const target = (
    url ??
    (await ctx.dialogs.prompt({
      title: t('connections.quick.title'),
      label: t('connections.quick.label'),
    })) ??
    ''
  ).trim();
  if (target === '') return;
  try {
    const { draft: parsed, warnings } = await ctx.core.connections.parseUrl({ url: target });
    const connections = useConnectionsStore();
    const file = parsed.file ?? null;
    if (file !== null && (parsed.host ?? null) === null) {
      const existing = connections.connections.find((c) => c.file === file);
      if (existing) {
        await openConnection(ctx, existing.id);
        return;
      }
      const driver = (await ctx.core.drivers.list()).find((d) => d.engine === (parsed.engine ?? 'sqlite'));
      if (!driver) throw new Error(t('connections.quick.noDriver'));
      const saved = await ctx.core.connections.save({
        draft: { ...blankDraft(driver), environment: 'local', name: baseName(file), file },
      });
      connections.upsert(saved);
      await openConnection(ctx, saved.id);
      return;
    }
    const { secrets, ...initial } = parsed;
    useConnectionsUiStore().openForm(
      {
        connectionId: null,
        initial: { ...initial, name: parsed.database ?? parsed.host ?? '' },
        warnings,
        quickConnect: true,
      },
      secrets?.dbPassword ? { dbPassword: secrets.dbPassword } : undefined,
    );
  } catch (error) {
    ctx.toasts.show({
      kind: 'error',
      title: t('connections.quick.failed'),
      description: toSuiteError(error).message,
    });
  }
}

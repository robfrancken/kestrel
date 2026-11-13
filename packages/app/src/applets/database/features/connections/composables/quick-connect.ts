import { toSuiteError, type ConnectionDraft } from '@suite/contracts';

import { errorText } from '#app/shared/error-text';
import { useConnectionsStore } from '#app/shell/stores/connections';
import type { FeatureContext } from '#app/shell/types';
import { blankDraft } from '../stores/draft';
import { useConnectionsUiStore } from '../stores/ui';
import { openConnection } from './open';
import { linkToWindowProject } from './project-link';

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
      confirmLabel: t('connections.quick.connect'),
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
      await linkToWindowProject(ctx.core, saved);
      await openConnection(ctx, saved.id);
      return;
    }
    openUrlForm(parsed, warnings);
  } catch (error) {
    ctx.toasts.show({
      kind: 'error',
      title: t('connections.quick.failed'),
      description: errorText(toSuiteError(error), ctx.i18n),
    });
  }
}

/**
 * Opens the new-connection form filled in from a parsed URL, as quick connect does: its main action saves and opens.
 * The URL's password goes to the form's secret fields, never the draft. `askForPassword` sets that password's policy
 * to "Ask every time", so it is only stored if the user changes that (the start page's "paste a connection URL").
 */
function openUrlForm(
  parsed: Partial<ConnectionDraft>,
  warnings: string[],
  options: { askForPassword?: boolean } = {},
): void {
  const { secrets, ...initial } = parsed;
  const password = secrets?.dbPassword ?? null;
  useConnectionsUiStore().openForm(
    {
      connectionId: null,
      initial: {
        ...initial,
        name: parsed.database ?? parsed.host ?? '',
        ...(password && options.askForPassword
          ? { secretPolicy: { ...initial.secretPolicy, dbPassword: 'ask' } }
          : {}),
      },
      warnings,
    },
    password ? { dbPassword: password } : undefined,
  );
}

/** The start page's "paste a connection URL": the form, filled in. Throws the core's error when it can't read `url`. */
export async function openFormFromUrl(ctx: FeatureContext, url: string): Promise<void> {
  const { draft, warnings } = await ctx.core.connections.parseUrl({ url: url.trim() });
  openUrlForm(draft, warnings, { askForPassword: true });
}

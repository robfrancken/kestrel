import {
  suiteError,
  toSuiteError,
  type ConnectionDraft,
  type EngineId,
  type SuiteError,
} from '@suite/contracts';

import { errorText } from '#app/shared/error-text';
import { useConnectionsStore } from '#app/shell/stores/connections';
import type { FeatureContext } from '#app/shell/types';
import { blankDraft } from '../stores/draft';
import { useConnectionsUiStore } from '../stores/ui';
import { openConnection } from './open';
import { linkToWindowProject } from './project-link';

// Quick connect (WP 1.11 scope item 7, CONN-10): a connection URL opens the form with an unsaved draft, which
// connects once the user confirms; a SQLite file opens its saved connection, or a new one for it (opening a local
// file is the confirmation). The shell also calls this for URLs and files the OS hands the app. Hunt 5, F15: a new
// file's connection is saved only once the file opens in a test, so a failure leaves nothing behind, and a failure
// shows as a toast wherever the user is.

const baseName = (path: string): string => path.split(/[\\/]/).pop() || path;

/** Main's open dialog for a database file, which grants it for that use (ROB-121). */
const chooseFile = async (ctx: FeatureContext): Promise<string | null> =>
  (await ctx.platform.openFile({ grant: 'database' }))?.[0] ?? null;

export async function quickConnect(ctx: FeatureContext, url?: string): Promise<void> {
  const t = (key: string): string => ctx.i18n.t(key);
  // Hunt 5, design call 14: in the desktop app the prompt's Browse… picks a file in main's dialog, chosen already.
  let browsed: string | null = null;
  const browse = async (): Promise<string | null> => (browsed = await chooseFile(ctx));
  const target = (
    url ??
    (await ctx.dialogs.prompt({
      title: t('connections.quick.title'),
      label: t('connections.quick.label'),
      confirmLabel: t('connections.quick.connect'),
      ...(ctx.platform.isElectron ? { pick: { label: t('connections.quick.browse'), run: browse } } : {}),
    })) ??
    ''
  ).trim();
  if (target === '') return;
  try {
    const { draft: parsed, warnings } = await ctx.core.connections.parseUrl({ url: target });
    const file = parsed.file ?? null;
    if (file !== null && (parsed.host ?? null) === null) {
      await connectFile(ctx, file, parsed.engine ?? 'sqlite', url === undefined && target !== browsed);
      return;
    }
    openUrlForm(parsed, warnings);
  } catch (error) {
    failed(ctx, toSuiteError(error));
  }
}

/** A quick connect that failed: a toast, wherever the user is. */
function failed(ctx: FeatureContext, error: SuiteError): void {
  ctx.toasts.show({
    kind: 'error',
    title: ctx.i18n.t('connections.quick.failed'),
    reason: errorText(error, ctx.i18n),
  });
}

/**
 * A database file: its saved connection, or a new one. The core opens only files the user chose (ROB-89), and a
 * granting dialog never opens at a path the window names (review of #102), so a path typed into the prompt is chosen
 * again in main's open dialog (`typedIn`); one picked with Browse…, or that the system or another view hands over, was
 * chosen already.
 */
async function connectFile(
  ctx: FeatureContext,
  typed: string,
  engine: EngineId,
  typedIn: boolean,
): Promise<void> {
  const connections = useConnectionsStore();
  const savedFor = (path: string) => connections.connections.find((c) => c.file === path);
  const known = savedFor(typed);
  if (known) {
    await openConnection(ctx, known.id);
    return;
  }
  const file = typedIn && ctx.platform.isElectron ? await chooseFile(ctx) : typed;
  if (file === null) return;
  const chosen = savedFor(file);
  if (chosen) {
    await openConnection(ctx, chosen.id);
    return;
  }
  // The file chosen may be another kind than the one typed.
  const kind =
    file === typed ? engine : ((await ctx.core.connections.parseUrl({ url: file })).draft.engine ?? engine);
  const driver = (await ctx.core.drivers.list()).find((d) => d.engine === kind);
  if (!driver) throw new Error(ctx.i18n.t('connections.quick.noDriver'));
  const draft = { ...blankDraft(driver), environment: 'local' as const, name: baseName(file), file };
  const tested = await ctx.core.connections.test({ draft });
  if (!tested.ok) {
    failed(
      ctx,
      tested.steps.find((step) => step.status === 'error')?.error ??
        suiteError('INTERNAL', ctx.i18n.t('connections.quick.notOpened')),
    );
    return;
  }
  const saved = await ctx.core.connections.save({ draft });
  connections.upsert(saved);
  await linkToWindowProject(ctx.core, saved);
  await openConnection(ctx, saved.id);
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
      fromUrl: true,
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

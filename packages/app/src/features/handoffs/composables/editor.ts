import { isSuiteError } from '@suite/contracts';

import { errorText } from '#app/shared/error-text';
import type { FeatureContext, HandoffArgs } from '#app/shell/types';

// shell.openInEditor (suite principles §5.3): the core runs the user's editor command (shell.editorCommand) without a
// shell, mapping the path from the Project's folder. Without a command set, a toast offers the setting.

export interface EditorPayload {
  path: string;
  line?: number;
  column?: number;
  remoteRoot?: string;
}

export async function openInEditor(ctx: FeatureContext, args: HandoffArgs<EditorPayload>): Promise<void> {
  const { path, line, column, remoteRoot } = args.payload;
  const t = (key: string, params?: Record<string, unknown>): string => ctx.i18n.t(key, params);
  try {
    await ctx.core.app.openInEditor({
      path,
      ...(line === undefined ? {} : { line }),
      ...(column === undefined ? {} : { column }),
      ...(remoteRoot === undefined ? {} : { remoteRoot }),
      ...(args.projectId === undefined ? {} : { projectId: args.projectId }),
    });
  } catch (error) {
    if (isSuiteError(error) && error.code === 'UNSUPPORTED') {
      ctx.toasts.show({
        kind: 'info',
        title: t('handoffs.editor.notSet'),
        description: t('handoffs.editor.notSetHint'),
        action: {
          label: t('handoffs.editor.set'),
          run: () =>
            void ctx.commands.execute('settings.open', { section: 'general' }).catch(() => undefined),
        },
      });
      return;
    }
    ctx.toasts.show({
      kind: 'error',
      // Named by its file name: the toast has no room for a long path.
      title: t('handoffs.editor.failed', { file: path.split(/[\\/]/).pop() || path }),
      ...(error instanceof Error ? { description: errorText(error, ctx.i18n) } : {}),
    });
  }
}

import { toSuiteError } from '@suite/contracts';

import { errorText } from '#app/shared/error-text';
import type { FeatureContext } from '#app/shell/types';
import type { ScriptFormat } from '../types';

// Save as file (WP 5.12 §2.7, database 1.x E9–E10): the desktop app's save dialog, which asks about replacing a file
// itself, then sqlFiles.write with `expect: 'any'`; in the browser a prompt for the path, written only as a new file
// unless the user confirms replacing it. The text is written byte for byte.

type SaveContext = Pick<FeatureContext, 'core' | 'platform' | 'dialogs' | 'toasts' | 'i18n'>;

const pad = (n: number) => String(n).padStart(2, '0');

/** `schema-diff.sql`, or Laravel's `2026_10_22_141503_schema_diff.php`. */
export function suggestedName(format: ScriptFormat, now = new Date()): string {
  if (format === 'sql') return 'schema-diff.sql';
  const date = `${now.getFullYear()}_${pad(now.getMonth() + 1)}_${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `${date}_${time}_schema_diff.php`;
}

const fileName = (path: string) => path.split(/[\\/]/).at(-1) ?? path;

export async function saveScript(ctx: SaveContext, text: string, format: ScriptFormat): Promise<boolean> {
  const t = (key: string, params?: Record<string, unknown>) => ctx.i18n.t(key, params);
  const name = suggestedName(format);
  let path: string | null;
  let expect: 'new' | 'any' = 'new';
  if (ctx.platform.isElectron) {
    const extension = format === 'sql' ? 'sql' : 'php';
    path = await ctx.platform.saveFile({
      title: t('schemaDiff.save.title'),
      defaultPath: name,
      filters: [
        {
          name: t(format === 'sql' ? 'schemaDiff.save.filterSql' : 'schemaDiff.save.filterPhp'),
          extensions: [extension],
        },
        { name: t('schemaDiff.save.filterAll'), extensions: ['*'] },
      ],
    });
    expect = 'any';
  } else
    path =
      (
        await ctx.dialogs.prompt({
          title: t('schemaDiff.save.title'),
          label: t('schemaDiff.save.label'),
          confirmLabel: t('schemaDiff.save.confirm'),
          initial: name,
        })
      )?.trim() || null;
  if (!path) return false;
  const write = (mode: 'new' | 'any') =>
    ctx.core.sqlFiles.write({ path, text, encoding: 'utf8', eol: 'lf', expect: mode });
  try {
    let result = await write(expect);
    if (result.status === 'exists') {
      const replace = await ctx.dialogs.confirm({
        title: t('schemaDiff.save.replaceTitle', { name: fileName(path) }),
        message: t('schemaDiff.save.replaceMessage', { name: fileName(path) }),
        confirmLabel: t('schemaDiff.save.replace'),
        destructive: true,
      });
      if (!replace) return false;
      result = await write('any');
    }
    if (result.status !== 'written') return false;
    ctx.toasts.show({ kind: 'success', title: t('schemaDiff.save.saved', { path }) });
    return true;
  } catch (cause) {
    ctx.toasts.show({
      kind: 'error',
      title: t('schemaDiff.save.failed'),
      description: errorText(toSuiteError(cause), ctx.i18n),
    });
    return false;
  }
}

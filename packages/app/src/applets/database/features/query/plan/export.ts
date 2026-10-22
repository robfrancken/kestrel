import { toSuiteError, type ExplainExportFormat, type ExplainPlan } from '@suite/contracts';

import type { FeatureContext } from '#app/shell/types';
import { fileHome } from '../files/home';
import { joinPath } from '../files/paths';
import { planJson } from './model';

// Exporting a plan (WP 5.9 plan §2.6): the user picks the file in main's save dialog, which grants the core that one
// path, and explain.export writes it. A browser has no such dialog: a prompt asks for the path, and the mock core keeps
// the file in memory.

type ExportContext = Pick<FeatureContext, 'core' | 'platform' | 'dialogs' | 'toasts' | 'i18n'>;

/** The formats this build writes; the flame graph's SVG and PNG come with WP 5.9 PR F2. */
export type PlanExportFormat = Extract<ExplainExportFormat, 'json'>;

const DATA: Record<PlanExportFormat, (plan: ExplainPlan) => string> = { json: planJson };

/** Asks where to save the plan and writes it there. False when the user cancelled or the write failed. */
export async function savePlan(
  ctx: ExportContext,
  plan: ExplainPlan,
  format: PlanExportFormat,
): Promise<boolean> {
  const t = (key: string, params?: Record<string, unknown>): string => ctx.i18n.t(key, params);
  const title = t('query.plan.export.title');
  const name = `plan.${format}`;
  let path = await ctx.platform.saveFile({
    title,
    defaultPath: name,
    filters: [{ name: format.toUpperCase(), extensions: [format] }],
    grant: true,
  });
  if (path === null && !ctx.platform.isElectron) {
    const home = fileHome();
    path =
      (
        await ctx.dialogs.prompt({
          title,
          label: t('query.plan.export.label'),
          initial: home === null ? name : joinPath(home, name, ctx.platform.platform),
        })
      )?.trim() || null;
  }
  if (!path) return false;
  try {
    await ctx.core.explain.export({ path, format, data: DATA[format](plan) });
    ctx.toasts.show({ kind: 'success', title: t('query.plan.export.done', { path }) });
    return true;
  } catch (cause) {
    ctx.toasts.show({
      kind: 'error',
      title: t('query.plan.export.failed'),
      description: toSuiteError(cause).message,
    });
    return false;
  }
}

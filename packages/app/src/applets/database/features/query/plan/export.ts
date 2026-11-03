import { toSuiteError, type ExplainExportFormat, type ExplainPlan } from '@suite/contracts';

import { errorText } from '#app/shared/error-text';
import { pickExportPath } from '#app/shared/export-file';
import { svgToPng } from '#app/shared/svg';
import type { FeatureContext } from '#app/shell/types';
import { fileHome } from '../files/home';
import { joinPath } from '../files/paths';
import { flameColors, flameSvg } from './image';
import { planJson, type WidthBy } from './model';

// Exporting a plan (WP 5.9 plan §2.6): the plan as JSON, or its flame graph as SVG or PNG in the theme on show. The
// user picks the file (pickExportPath: main's save dialog, which grants the core that one path, or a prompt in a
// browser), and explain.export writes it.

type ExportContext = Pick<FeatureContext, 'core' | 'platform' | 'dialogs' | 'toasts' | 'i18n'>;

/** The file's content: text, or a PNG's base64. The flame graph's widths are by `by`, as on screen. */
const DATA: Record<ExplainExportFormat, (plan: ExplainPlan, by: WidthBy) => string | Promise<string>> = {
  json: planJson,
  svg: (plan, by) => flameSvg(plan, by, flameColors()),
  png: (plan, by) => svgToPng(flameSvg(plan, by, flameColors())),
};

/** Asks where to save the plan and writes it there. False when the user cancelled or the write failed. */
export async function savePlan(
  ctx: ExportContext,
  plan: ExplainPlan,
  format: ExplainExportFormat,
  by: WidthBy,
): Promise<boolean> {
  const t = (key: string, params?: Record<string, unknown>): string => ctx.i18n.t(key, params);
  const name = `plan.${format}`;
  const home = fileHome();
  const path = await pickExportPath(ctx, {
    title: t('query.plan.export.title'),
    label: t('query.plan.export.label'),
    name,
    extension: format,
    initial: home === null ? name : joinPath(home, name, ctx.platform.platform),
  });
  if (!path) return false;
  try {
    await ctx.core.explain.export({ path, format, data: await DATA[format](plan, by) });
    ctx.toasts.show({ kind: 'success', title: t('query.plan.export.done', { path }) });
    return true;
  } catch (cause) {
    ctx.toasts.show({
      kind: 'error',
      title: t('query.plan.export.failed'),
      description: errorText(toSuiteError(cause), ctx.i18n),
    });
    return false;
  }
}

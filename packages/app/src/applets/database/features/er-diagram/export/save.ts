import { DIAGRAM_EXPORT_MAX_BYTES, toSuiteError, type DiagramExportFormat } from '@suite/contracts';

import { errorText } from '#app/shared/error-text';
import { pickExportPath } from '#app/shared/export-file';
import { svgToPng } from '#app/shared/svg';
import type { FeatureContext } from '#app/shell/types';
import type { DiagramSession } from '../composables/session';
import { mermaidText } from './mermaid';
import { diagramColors, diagramSvg, type DiagramLabels } from './svg';

// Exporting the diagram (WP 5.8 plan §2.8): the view or the whole diagram as SVG or PNG, or the tables as Mermaid
// text. The user picks the file (pickExportPath: main's save dialog, which grants the core that one path, or a prompt
// in a browser), and diagram.export writes it. A PNG too big for one message is drawn again at half the size, then
// refused with a toast. Copy puts a PNG or the Mermaid text on the clipboard.

type ExportContext = Pick<FeatureContext, 'core' | 'platform' | 'dialogs' | 'toasts' | 'i18n'>;
type Source = Pick<DiagramSession, 'model' | 'layout' | 'payload' | 'view'>;

const labelsOf = (ctx: ExportContext): DiagramLabels => ({
  pk: ctx.i18n.t('erDiagram.marker.pk'),
  fk: ctx.i18n.t('erDiagram.marker.fk'),
  uq: ctx.i18n.t('erDiagram.marker.uq'),
  more: (n) => ctx.i18n.t('erDiagram.export.more', { n }),
  elsewhere: ctx.i18n.t('erDiagram.node.elsewhere'),
  notLoaded: ctx.i18n.t('erDiagram.node.notLoaded'),
});

/** The SVG of the view (or the whole diagram), or null before the diagram is laid out. */
function svgOf(ctx: ExportContext, source: Source, whole: boolean): string | null {
  const model = source.model.value;
  const layout = source.layout.value;
  if (!model || !layout) return null;
  const area = whole ? layout.bounds : (source.view?.area() ?? layout.bounds);
  return diagramSvg({
    model,
    layout,
    colors: diagramColors(),
    labels: labelsOf(ctx),
    area,
    compact: source.payload.value.compact,
  });
}

/** The PNG's base64, at twice the size, else at its own, within one message; null when even that is too big. */
async function pngOf(svg: string): Promise<string | null> {
  for (const scale of [2, 1]) {
    const png = await svgToPng(svg, scale);
    if (png.length <= DIAGRAM_EXPORT_MAX_BYTES) return png;
  }
  return null;
}

/** The file name the dialog suggests: the scope's name, with anything but [A-Za-z0-9_.-] as `_`. */
function fileName(source: Source, format: DiagramExportFormat): string {
  const p = source.payload.value;
  return `${(p.schema ?? p.database ?? 'diagram').replace(/[^A-Za-z0-9_.-]/g, '_')}-diagram.${format}`;
}

const tooLarge = (ctx: ExportContext) =>
  ctx.toasts.show({ kind: 'error', title: ctx.i18n.t('erDiagram.export.tooLarge') });

/** Asks where to save the diagram and writes it there. False when the user cancelled or it failed. */
export async function saveDiagram(
  ctx: ExportContext,
  source: Source,
  format: DiagramExportFormat,
  whole: boolean,
): Promise<boolean> {
  const t = (key: string, params?: Record<string, unknown>): string => ctx.i18n.t(key, params);
  const model = source.model.value;
  if (!model) return false;
  const path = await pickExportPath(ctx, {
    title: t('erDiagram.export.title'),
    label: t('erDiagram.export.label'),
    name: fileName(source, format),
    extension: format,
  });
  if (!path) return false;
  try {
    const svg = format === 'mmd' ? null : svgOf(ctx, source, whole);
    const data = format === 'mmd' ? mermaidText(model) : format === 'svg' ? svg : svg && (await pngOf(svg));
    if (data === null) {
      tooLarge(ctx);
      return false;
    }
    await ctx.core.diagram.export({ path, format, data });
    ctx.toasts.show({ kind: 'success', title: t('erDiagram.export.done', { path }) });
    return true;
  } catch (cause) {
    ctx.toasts.show({
      kind: 'error',
      title: t('erDiagram.export.failed'),
      description: errorText(toSuiteError(cause), ctx.i18n),
    });
    return false;
  }
}

/** Puts the view (or the whole diagram) on the clipboard as one PNG. */
export async function copyImage(ctx: ExportContext, source: Source, whole: boolean): Promise<boolean> {
  const svg = svgOf(ctx, source, whole);
  if (svg === null) return false;
  try {
    const png = await pngOf(svg);
    if (png === null) {
      tooLarge(ctx);
      return false;
    }
    const bytes = Uint8Array.from(atob(png), (char) => char.charCodeAt(0));
    await ctx.platform.clipboard.writeImage(new Blob([bytes], { type: 'image/png' }));
    ctx.toasts.show({ kind: 'success', title: ctx.i18n.t('erDiagram.copy.imageDone') });
    return true;
  } catch (cause) {
    ctx.toasts.show({
      kind: 'error',
      title: ctx.i18n.t('erDiagram.copy.failed'),
      description: errorText(toSuiteError(cause), ctx.i18n),
    });
    return false;
  }
}

/** Puts the tables, as Mermaid text, on the clipboard. */
export async function copyMermaid(ctx: ExportContext, source: Source): Promise<boolean> {
  const model = source.model.value;
  if (!model) return false;
  await ctx.platform.clipboard.writeText(mermaidText(model));
  ctx.toasts.show({ kind: 'success', title: ctx.i18n.t('erDiagram.copy.mermaidDone') });
  return true;
}

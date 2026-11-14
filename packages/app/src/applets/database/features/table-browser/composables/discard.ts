import type { FeatureContext } from '#app/shell/types';
import type { TableTabController } from '../stores/table-tabs';

// Discarding staged edits empties them and their undo history, so the toolbar button and the command ask first,
// naming how many changes go (UI clarity audit item 15).

/** Asks, then discards every staged edit of the tab; false when the user cancels. */
export async function confirmDiscard(
  ctx: Pick<FeatureContext, 'dialogs' | 'i18n'>,
  controller: Pick<TableTabController, 'edits' | 'editing' | 'review'>,
): Promise<boolean> {
  const count = controller.edits.pending.value;
  if (count > 0) {
    const ok = await ctx.dialogs.confirm({
      title: ctx.i18n.t('tableBrowser.discard.title', { count }),
      message: ctx.i18n.t('tableBrowser.discard.message'),
      confirmLabel: ctx.i18n.t('tableBrowser.toolbar.discard', { count }),
      destructive: true,
    });
    if (!ok) return false;
  }
  controller.edits.discard();
  controller.review.close();
  controller.editing.publishActiveRow();
  return true;
}

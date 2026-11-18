import { toSuiteError } from '@suite/contracts';

import { errorText } from '#app/shared/error-text';
import type { CloseReason, ClosingAsk, FeatureContext, TabOf } from '#app/shell/types';
import { pendingResults } from '../editing/use-result-editing';
import type { QueryTabs } from '../stores/query-tabs';
import { findSavedQuery, saveTab } from './entry-points';
import type { QueryTab, QueryTabPayload } from './tab-controller';

// A query tab's work when its window closes or the app quits (hunt 5 F11, F12). Quitting keeps the tab's text and file
// for the next start (hot exit, E11), so it asks only about pending result edits, which live in memory. Closing the
// window loses the tab for good: it asks what closing the tab asks (a modified file, pending edits, an open
// transaction), then about query text saved nowhere, with the file's "Save changes to …?" (Save keeps it as a saved
// query).

/** The tab's text as the controller has it, or as its draft does when it hasn't been on screen. */
async function currentText(
  ctx: FeatureContext,
  tab: TabOf<QueryTabPayload>,
  live: QueryTab | null,
): Promise<string> {
  if (live) return live.text.value;
  const draft = await ctx.core.drafts.get({ tabId: tab.id }).catch(() => null);
  return draft?.content ?? tab.payload.closedText ?? '';
}

/** Text that isn't in a file or a saved query as it is now. A file tab's own check covers its file. */
async function unsavedText(
  ctx: FeatureContext,
  tab: TabOf<QueryTabPayload>,
  live: QueryTab | null,
): Promise<boolean> {
  if (tab.payload.file) return false;
  const text = await currentText(ctx, tab, live);
  const savedId = tab.payload.savedQueryId;
  // A saved query that can't be read now counts as different: asking is the safe side.
  if (savedId) return (await findSavedQuery(ctx, savedId).catch(() => null))?.sql !== text;
  return text.trim() !== '';
}

export async function queryTabClosing(
  ctx: FeatureContext,
  tabs: QueryTabs,
  tab: TabOf<QueryTabPayload>,
  title: string,
  reason: CloseReason,
): Promise<ClosingAsk | null> {
  const live = tabs.peek(tab.id);
  if (reason === 'quit') return live && pendingResults(tab.id).length > 0 ? () => live.settleEdits() : null;
  const asks =
    (live ? live.closeAsks() : tab.payload.file?.modified === true) || (await unsavedText(ctx, tab, live));
  if (!asks) return null;
  return async () => {
    // On screen now: a tab that wasn't gets its controller, and its file is checked against the disk.
    const controller = tabs.get(tab.id);
    if (!controller) return true;
    await controller.ready;
    if (!(await controller.canClose(title))) return false;
    const current = ctx.tabs.find((t) => t.id === tab.id) as TabOf<QueryTabPayload> | null;
    if (!current || !(await unsavedText(ctx, current, controller))) return true;
    const choice = await tabs.deps.files.prompt.ask(title);
    if (choice === 'cancel') return false;
    if (choice === 'discard') return true;
    // A save that fails keeps the window, saying why: the user asked for the text to be kept.
    return saveTab(ctx, controller, { asNew: false }).then(
      (saved) => saved !== null,
      (error: unknown) => {
        ctx.toasts.show({
          kind: 'error',
          title: ctx.i18n.t('query.save.failed'),
          reason: errorText(toSuiteError(error), ctx.i18n),
        });
        return false;
      },
    );
  };
}

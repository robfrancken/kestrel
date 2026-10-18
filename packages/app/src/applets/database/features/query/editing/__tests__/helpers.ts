import type { TestApp } from '#app/shell/__tests__/harness';
import type { QueryTab } from '#app/applets/database/features/query/composables/tab-controller';
import { newTab, settle, until, waitFor } from '#app/applets/database/features/query/__tests__/helpers';
import { findResultEditing, type ResultEditing } from '../use-result-editing';

// Shared by the result-editing tests: run a query and get its editing controller, and emit grid events.

/** Emits a DataGrid event as the grid would (the grid's own tests cover its gestures). */
export function emitFromGrid(resultId: string, event: string, payload: unknown): void {
  const root = document.querySelector(`[data-testid="query.result.${resultId}"] [data-testid="grid.root"]`);
  const instance = (
    root as unknown as { __vueParentComponent?: { emit(e: string, p: unknown): void } } | null
  )?.__vueParentComponent;
  if (!instance) throw new Error(`No grid for result ${resultId}`);
  instance.emit(event, payload);
}

/** Runs `sql` in a new tab and returns its first result's editing controller once the result is on screen. */
export async function runResult(
  a: TestApp,
  sql: string,
): Promise<{ tab: QueryTab; resultId: string; editing: ResultEditing }> {
  const tab = await newTab(a, { sql });
  await a.shell.commands.execute('query.runAll', { tabId: tab.id });
  await until(() => tab.run.value?.finished === true);
  const resultId = tab.run.value?.results[0]?.info.resultId ?? '';
  await waitFor(`query.result.${resultId}`);
  await until(() => findResultEditing(resultId) !== undefined);
  const editing = findResultEditing(resultId);
  if (!editing) throw new Error('no editing controller');
  await editing.source.value.ensureRange(0, 20);
  await settle();
  return { tab, resultId, editing };
}

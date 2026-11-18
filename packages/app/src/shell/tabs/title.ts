import type { TabState } from '@suite/contracts';

import type { Registry } from '../registry';

/** A tab's title as its strip shows it: its tab type's, else the one it was opened with. */
export const titleOf = (registry: Registry, tab: TabState): string =>
  registry.tabTypes.get(tab.type)?.title(tab) ?? tab.title;

/** Whether a tab's title is a name, never translated (TabTypeDefinition.titleIsName). */
export const titleIsName = (registry: Registry, tab: TabState): boolean =>
  registry.tabTypes.get(tab.type)?.titleIsName?.(tab) ?? false;

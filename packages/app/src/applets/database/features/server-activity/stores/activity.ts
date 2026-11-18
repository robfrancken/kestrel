import { createActivityTab, type ActivityTab, type ActivityTabDeps } from '../composables/tab';

// The Server activity tabs' state, keyed by tab id (spec 03 §6): created when a tab first mounts, kept while its
// component is off screen, disposed when the tab closes.

const tabs = new Map<string, ActivityTab>();

export function activityTab(deps: ActivityTabDeps): ActivityTab {
  let tab = tabs.get(deps.tabId);
  if (!tab) tabs.set(deps.tabId, (tab = createActivityTab(deps)));
  return tab;
}

export const findActivityTab = (tabId: string): ActivityTab | null => tabs.get(tabId) ?? null;

export function disposeActivityTab(tabId: string): void {
  tabs.get(tabId)?.dispose();
  tabs.delete(tabId);
}

/** Every tab's state goes (the feature is unloading, or a test ends). */
export function disposeActivityTabs(): void {
  for (const id of [...tabs.keys()]) disposeActivityTab(id);
}

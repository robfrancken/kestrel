import { createUsersTab, type UsersTab, type UsersTabDeps } from '../composables/tab';

// The Users & roles tabs' state, keyed by tab id (spec 03 §6): created when a tab first mounts, kept while its
// component is off screen, disposed (its staged changes and passwords with it) when the tab closes.

const tabs = new Map<string, UsersTab>();

export function usersTab(deps: UsersTabDeps): UsersTab {
  let tab = tabs.get(deps.tabId);
  if (!tab) tabs.set(deps.tabId, (tab = createUsersTab(deps)));
  return tab;
}

export const findUsersTab = (tabId: string): UsersTab | null => tabs.get(tabId) ?? null;

export function disposeUsersTab(tabId: string): void {
  tabs.get(tabId)?.dispose();
  tabs.delete(tabId);
}

/** Every tab's state goes (the feature is unloading, or a test ends). */
export function disposeUsersTabs(): void {
  for (const id of [...tabs.keys()]) disposeUsersTab(id);
}

import { defineHandlers } from '../server/handlers';

// workspace.*, drafts.* and uiState.* (spec 02 §5.18), straight onto the app store.
export default defineHandlers({
  'workspace.load': ({ windowId }, { services }) => services.store.workspace.load(windowId),
  'workspace.save': ({ state }, { services }) => services.store.workspace.save(state),
  'workspace.listWindows': (_params, { services }) => services.store.workspace.listWindows(),
  'workspace.deleteWindow': ({ windowId }, { services }) => services.store.workspace.deleteWindow(windowId),
  'drafts.get': ({ tabId }, { services }) => services.store.drafts.get(tabId),
  'drafts.save': ({ draft }, { services }) => services.store.drafts.save(draft),
  'drafts.delete': ({ tabId }, { services }) => services.store.drafts.delete(tabId),
  'uiState.get': ({ key }, { services }) => ({ value: services.store.uiState.get(key) ?? null }),
  'uiState.set': ({ key, value }, { services }) => services.store.uiState.set(key, value),
});

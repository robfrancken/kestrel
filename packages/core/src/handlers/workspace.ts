import { projectsOf } from '../runtime/internals';
import { defineHandlers } from '../server/handlers';

// workspace.*, drafts.* and uiState.* (spec 02 §5.18), straight onto the app store. Saving a window also updates
// which Project folders the core watches (suite integration design §4.1).
export default defineHandlers({
  'workspace.load': ({ windowId }, { services }) => {
    const state = services.store.workspace.load(windowId);
    // Windows saved before Projects have no activeProject (§4.5).
    return state === null ? null : { ...state, activeProject: state.activeProject ?? null };
  },
  'workspace.save': ({ state }, { services }) => {
    services.store.workspace.save(state);
    projectsOf(services)?.syncWatches();
  },
  'workspace.listWindows': (_params, { services }) => services.store.workspace.listWindows(),
  'workspace.deleteWindow': ({ windowId }, { services }) => {
    services.store.workspace.deleteWindow(windowId);
    projectsOf(services)?.syncWatches();
  },
  'drafts.get': ({ tabId }, { services }) => services.store.drafts.get(tabId),
  'drafts.save': ({ draft }, { services }) => services.store.drafts.save(draft),
  'drafts.delete': ({ tabId }, { services }) => services.store.drafts.delete(tabId),
  'uiState.get': ({ key }, { services }) => ({ value: services.store.uiState.get(key) ?? null }),
  'uiState.set': ({ key, value }, { services }) => services.store.uiState.set(key, value),
});

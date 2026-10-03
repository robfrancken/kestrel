import { defineMockHandlers } from '../runtime/define';

// workspace.*, drafts.* and uiState.* share this file, as they share handlers/workspace.ts in the core (spec 02 §6.4).
export default defineMockHandlers({
  'workspace.load': ({ windowId }, { mock }) => structuredClone(mock.workspaces.get(windowId) ?? null),
  'workspace.save': ({ state }, { mock }) => {
    mock.workspaces.set(state.windowId, structuredClone(state));
    mock.persist('workspaces');
  },
  'workspace.listWindows': (_params, { mock }) => [...mock.workspaces.keys()].sort(),
  'workspace.deleteWindow': ({ windowId }, { mock }) => {
    mock.workspaces.delete(windowId);
    mock.persist('workspaces');
  },
  'drafts.get': ({ tabId }, { mock }) => structuredClone(mock.drafts.get(tabId) ?? null),
  'drafts.save': ({ draft }, { mock }) => {
    mock.drafts.set(draft.tabId, structuredClone(draft));
    mock.persist('drafts');
  },
  'drafts.delete': ({ tabId }, { mock }) => {
    mock.drafts.delete(tabId);
    mock.persist('drafts');
  },
  'uiState.get': ({ key }, { mock }) => ({
    value: mock.uiState.has(key) ? structuredClone(mock.uiState.get(key)) : null,
  }),
  'uiState.set': ({ key, value }, { mock }) => {
    mock.uiState.set(key, structuredClone(value));
    mock.persist('uiState');
  },
});

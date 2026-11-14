import { aiCancel, aiComplete, aiContext } from '../runtime/ai-context';
import {
  aiAccessList,
  aiModels,
  aiStatus,
  removeAiProvider,
  saveAiProvider,
  setAiAccess,
  setAiDefault,
  setAiEnabled,
  setAiKey,
  testAiProvider,
} from '../runtime/ai';
import { defineMockHandlers } from '../runtime/define';

// ai.* (WPs 5.16 and 5.17, 2.42.0): the AI switch, providers, each connection's opt-in, the context and completions.

export default defineMockHandlers({
  'ai.status': (_params, { mock }) => aiStatus(mock),
  'ai.setEnabled': ({ enabled }, { mock }) => setAiEnabled(mock, enabled),
  'ai.providers.save': ({ provider }, { mock }) => saveAiProvider(mock, provider),
  'ai.providers.remove': ({ id }, { mock }) => {
    removeAiProvider(mock, id);
    return null;
  },
  'ai.providers.setKey': ({ id, key }, { mock }) => setAiKey(mock, id, key),
  'ai.providers.setDefault': ({ id }, { mock }) => setAiDefault(mock, id),
  'ai.providers.test': ({ id }, { mock }) => testAiProvider(mock, id),
  'ai.providers.models': ({ id }, { mock }) => aiModels(mock, id),
  'ai.access.list': (_params, { mock }) => aiAccessList(mock),
  'ai.access.set': (params, { mock }) => setAiAccess(mock, params),
  'ai.context': ({ request }, { mock, origin }) => aiContext(mock, origin, request),
  'ai.complete': ({ contextHash }, { mock, origin }) => aiComplete(mock, origin, contextHash),
  'ai.cancel': ({ runId }, { mock, origin }) => {
    aiCancel(mock, origin, runId);
    return null;
  },
});

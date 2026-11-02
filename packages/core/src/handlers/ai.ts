import { aiOf } from '../ai/state';
import { defineHandlers, pendingHandlers } from '../server/handlers';

// ai.* (WPs 5.16 and 5.17, 2.42.0): the AI switch, providers and their keys, each connection's opt-in, the context
// and completions. The switch and the providers are WP 5.16's PR 2; access and the context come in its PR 3, and
// completions in its PR 4: until then each of those answers UNSUPPORTED.

export default defineHandlers({
  'ai.status': (_params, { services }) => aiOf(services).status(),
  'ai.setEnabled': ({ enabled }, { services }) => aiOf(services).setEnabled(enabled),
  'ai.providers.save': ({ provider }, { services }) => aiOf(services).save(provider),
  'ai.providers.remove': ({ id }, { services }) => aiOf(services).remove(id),
  'ai.providers.setKey': ({ id, key }, { services }) => aiOf(services).setKey(id, key),
  'ai.providers.setDefault': ({ id }, { services }) => aiOf(services).setDefault(id),
  'ai.providers.test': ({ id }, { services, signal }) => aiOf(services).test(id, signal),
  'ai.providers.models': ({ id }, { services, signal }) => aiOf(services).models(id, signal),
  ...pendingHandlers('5.16', ['ai.access.list', 'ai.access.set', 'ai.context', 'ai.complete', 'ai.cancel']),
});

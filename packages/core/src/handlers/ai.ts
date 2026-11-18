import { aiOf } from '../ai/state';
import { defineHandlers } from '../server/handlers';

// ai.* (WPs 5.16 and 5.17, 2.42.0): the AI switch, providers and their keys, each connection's opt-in, the context
// and completions: WP 5.16's PRs 2 (the switch, providers and keys), 3 (access and the context) and 4 (completions).

export default defineHandlers({
  'ai.status': (_params, { services }) => aiOf(services).status(),
  'ai.setEnabled': ({ enabled }, { services }) => aiOf(services).setEnabled(enabled),
  'ai.providers.save': ({ provider }, { services }) => aiOf(services).save(provider),
  'ai.providers.remove': ({ id }, { services }) => aiOf(services).remove(id),
  'ai.providers.setKey': ({ id, key }, { services }) => aiOf(services).setKey(id, key),
  'ai.providers.setDefault': ({ id }, { services }) => aiOf(services).setDefault(id),
  'ai.providers.test': ({ id }, { services, signal }) => aiOf(services).test(id, signal),
  'ai.providers.models': ({ id }, { services, signal }) => aiOf(services).models(id, signal),
  'ai.access.list': (_params, { services }) => aiOf(services).accessList(),
  'ai.access.set': (params, { services }) => aiOf(services).setAccess(params),
  'ai.context': ({ request }, { services, origin, signal }) =>
    aiOf(services).context(request, origin, signal),
  'ai.complete': ({ contextHash }, { services, origin }) => aiOf(services).complete(contextHash, origin),
  'ai.cancel': ({ runId }, { services, origin }) => aiOf(services).cancel(runId, origin),
});

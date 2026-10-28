import { pendingHandlers } from '#core/server/handlers';

// ai.* (WPs 5.16 and 5.17, 2.42.0): the AI switch, providers and their keys, each connection's opt-in, the context
// and completions. WP 5.16's PRs 2 to 4 implement them; until then each answers UNSUPPORTED.

export default pendingHandlers('5.16', [
  'ai.status',
  'ai.setEnabled',
  'ai.providers.save',
  'ai.providers.remove',
  'ai.providers.setKey',
  'ai.providers.setDefault',
  'ai.providers.test',
  'ai.providers.models',
  'ai.access.list',
  'ai.access.set',
  'ai.context',
  'ai.complete',
  'ai.cancel',
]);

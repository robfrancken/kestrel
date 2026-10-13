import { reactive } from 'vue';

import type { ContextKeys, ContextKeyService } from '../shell/types';

type Values = Omit<ContextKeys, 'commandExists'>;

/** The context keys of spec 02 §9.2, reactive. `commandExists` is answered by the command registry. */
export function createContextKeys(
  platform: ContextKeys['platform'],
  commandExists: (id: string) => boolean,
): ContextKeyService & {
  /** A live view of every key, for `when` clauses. */
  readonly view: ContextKeys;
} {
  const values = reactive<Values>({
    platform,
    'applet.id': 'database',
    'connection.id': null,
    'connection.engine': null,
    'connection.environment': null,
    'connection.state': null,
    'connection.capabilities': null,
    'safety.level': null,
    'tab.id': null,
    'tab.type': null,
    focus: 'other',
    'grid.hasSelection': false,
    'grid.editable': false,
    'editor.hasSelection': false,
    'query.running': false,
  });
  const view = new Proxy(values as unknown as ContextKeys, {
    get: (target, key) =>
      key === 'commandExists' ? commandExists : (target as unknown as Record<PropertyKey, unknown>)[key],
  });
  return {
    view,
    get: (key) => view[key],
    set: (key, value) => {
      if (key !== 'commandExists') Reflect.set(values, key, value);
    },
  };
}

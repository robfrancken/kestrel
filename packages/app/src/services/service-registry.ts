import { shallowRef } from 'vue';

import type { ActiveRow, ActiveRowContext, KnownServices, ServiceRegistry } from '../shell/types';

/** The shell's activeRow store (spec 02 §9.3). */
export function createActiveRow(): ActiveRowContext {
  const row = shallowRef<ActiveRow | null>(null);
  return { set: (value) => (row.value = value), get: () => row.value };
}

/** Services a feature may replace in `setup` (spec 03 §5): the last registration wins. */
export function createServiceRegistry(defaults: KnownServices): ServiceRegistry {
  const services = shallowRef<KnownServices>({ ...defaults });
  return {
    register(id, impl) {
      services.value = { ...services.value, [id]: impl };
    },
    get: (id) => services.value[id],
  };
}

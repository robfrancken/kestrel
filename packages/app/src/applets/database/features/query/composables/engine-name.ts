import { shallowRef, watch, type ShallowRef } from 'vue';

import type { FeatureContext } from '#app/shell/types';

/**
 * The connection's engine as drivers.list names it (WP 5.5 PR 6: the asyncMutations hint), looked up only while
 * `wanted` is true; the engine id until the list arrives, or when it doesn't.
 */
export function useEngineName(
  ctx: Pick<FeatureContext, 'core'>,
  engine: () => string | null,
  wanted: () => boolean,
): ShallowRef<string> {
  const name = shallowRef('');
  watch(
    () => (wanted() ? engine() : null),
    async (id) => {
      name.value = id ?? '';
      if (id === null) return;
      const drivers = await ctx.core.drivers.list().catch(() => []);
      if (engine() === id) name.value = drivers.find((d) => d.engine === id)?.displayName ?? id;
    },
    { immediate: true },
  );
  return name;
}

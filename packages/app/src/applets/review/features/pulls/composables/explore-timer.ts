import type { ReviewSession } from '@suite/contracts';
import { useIntervalFn } from '@vueuse/core';
import { computed, shallowRef, type ComputedRef } from 'vue';

import { elapsedOf, timerText } from './explore';

// An exploratory session's timer, ticking (review Phase 3 plan §3.2.1): the core's state is the truth, this counts on
// from it each second while it runs, for the header's ring and the panel's "Time's up".
export function useExploreTimer(session: () => ReviewSession | null): {
  timer: ComputedRef<{ shown: string; over: number | null } | null>;
  /** Whole minutes spent, for the ring. */
  minutes: ComputedRef<number>;
  /** What the timer's button does: start, pause or resume. */
  action: ComputedRef<'start' | 'pause' | 'resume' | null>;
} {
  const now = shallowRef(Date.now());
  const state = computed(() => session()?.explore ?? null);
  useIntervalFn(() => {
    if (state.value?.runningSince) now.value = Date.now();
  }, 1_000);
  return {
    timer: computed(() => (state.value ? timerText(state.value, now.value) : null)),
    minutes: computed(() => (state.value ? Math.floor(elapsedOf(state.value, now.value) / 60_000) : 0)),
    action: computed(() => {
      const shown = state.value;
      if (!shown) return null;
      if (shown.runningSince !== null) return 'pause';
      return shown.elapsedMs === 0 ? 'start' : 'resume';
    }),
  };
}

import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import type { CloneRequest } from '../types';

// The clone dialog's request: one at a time, each hand-off replacing whatever was showing.

export const useCloneStore = defineStore('clone.ui', () => {
  const request = shallowRef<CloneRequest | null>(null);
  /** Bumped on every open, so a dialog opened again with the same request plans afresh. */
  const opened = shallowRef(0);

  function open(next: CloneRequest): void {
    request.value = next;
    opened.value += 1;
  }

  function close(): void {
    request.value = null;
  }

  return { request, opened, open, close };
});

import type { ConfirmationRequired, SafetyOrigin } from '@suite/contracts';
import { shallowRef, type ShallowRef } from 'vue';

// executionConfirm requests wait here; ConfirmDialog.vue shows the first one and answers it.

export type ExecutionRequest = ConfirmationRequired & { origin: SafetyOrigin };

export interface PendingConfirm {
  id: number;
  request: ExecutionRequest;
  resolve(ok: boolean): void;
}

export interface ConfirmQueue {
  readonly items: Readonly<ShallowRef<readonly PendingConfirm[]>>;
  push(request: ExecutionRequest): Promise<boolean>;
  /** Answers a request once and removes it; a second answer for the same id is ignored. */
  answer(id: number, ok: boolean): void;
  /** Answers everything with false (the feature is being torn down). */
  cancelAll(): void;
}

export function createConfirmQueue(): ConfirmQueue {
  const items = shallowRef<readonly PendingConfirm[]>([]);
  let next = 1;
  return {
    items,
    push: (request) =>
      new Promise<boolean>((resolve) => {
        items.value = [...items.value, { id: next++, request, resolve }];
      }),
    answer(id, ok) {
      const item = items.value.find((i) => i.id === id);
      if (!item) return;
      items.value = items.value.filter((i) => i.id !== id);
      item.resolve(ok);
    },
    cancelAll() {
      for (const item of items.value) item.resolve(false);
      items.value = [];
    },
  };
}

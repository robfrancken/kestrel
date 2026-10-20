import type { EnvironmentTag, SafeModeLevel } from '@suite/contracts';
import { shallowRef, type ShallowRef } from 'vue';

import type { ExecutionConfirmRequest } from '#app/shell/types';

// Requests for the feature's dialogs wait here; each dialog shows the first one of its queue and answers it.

export type ExecutionRequest = ExecutionConfirmRequest;

/**
 * Lowering safe mode on a production connection, or the default level for production connections (WP 2.6 item 2).
 * `typedText` is what must be typed when `requireTypedName`: the connection name, or the environment's name.
 */
export interface LowerLevelRequest {
  scope: 'connection' | 'environmentDefault';
  /** The connection's name; for an environment default, the environment's name. */
  connectionName: string;
  typedText: string;
  environment: EnvironmentTag;
  from: SafeModeLevel;
  to: SafeModeLevel;
  requireTypedName: boolean;
}

export interface Pending<R> {
  id: number;
  request: R;
  resolve(ok: boolean): void;
}

export interface ConfirmQueue<R> {
  readonly items: Readonly<ShallowRef<readonly Pending<R>[]>>;
  push(request: R): Promise<boolean>;
  /** Answers a request once and removes it; a second answer for the same id is ignored. */
  answer(id: number, ok: boolean): void;
  /** Answers everything with false (the feature is being torn down). */
  cancelAll(): void;
}

export function createConfirmQueue<R>(): ConfirmQueue<R> {
  const items = shallowRef<readonly Pending<R>[]>([]);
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

import type { ConfirmationRequired, SafetyOrigin } from '@suite/contracts';
import { shallowRef } from 'vue';

import type { DialogService, PromptPick } from '../shell/types';

// The DialogService (spec 02 §9.3): requests queue up and DialogHost.vue shows the first one.

export type DialogRequest =
  | {
      id: number;
      kind: 'confirm';
      title: string;
      message: string;
      confirmLabel: string;
      destructive: boolean;
      resolve(ok: boolean): void;
    }
  | {
      id: number;
      kind: 'prompt';
      title: string;
      label: string;
      initial: string;
      secret: boolean;
      confirmLabel: string;
      pick?: PromptPick;
      resolve(value: string | null): void;
    }
  | { id: number; kind: 'alert'; title: string; message: string; resolve(): void }
  | {
      id: number;
      kind: 'execution';
      request: ConfirmationRequired & { origin: SafetyOrigin };
      resolve(ok: boolean): void;
    };

export interface ShellDialogs extends DialogService {
  readonly queue: Readonly<{ value: readonly DialogRequest[] }>;
  /** The default executionConfirm (WP 0.4 item 4): lists the statements; WP 2.6 replaces it. */
  confirmExecution(request: ConfirmationRequired & { origin: SafetyOrigin }): Promise<boolean>;
  /** Removes a request once its dialog has answered. */
  done(id: number): void;
}

export function createDialogs(): ShellDialogs {
  const queue = shallowRef<DialogRequest[]>([]);
  let next = 1;
  const push = <T>(make: (id: number, resolve: (value: T) => void) => DialogRequest): Promise<T> =>
    new Promise<T>((resolve) => {
      queue.value = [...queue.value, make(next++, resolve)];
    });
  return {
    queue,
    confirm: (opts) =>
      push<boolean>((id, resolve) => ({ id, kind: 'confirm', destructive: false, ...opts, resolve })),
    prompt: (opts) =>
      push<string | null>((id, resolve) => ({
        id,
        kind: 'prompt',
        initial: '',
        secret: false,
        ...opts,
        resolve,
      })),
    alert: (opts) => push<void>((id, resolve) => ({ id, kind: 'alert', ...opts, resolve })),
    confirmExecution: (request) =>
      push<boolean>((id, resolve) => ({ id, kind: 'execution', request, resolve })),
    done(id) {
      queue.value = queue.value.filter((r) => r.id !== id);
    },
  };
}

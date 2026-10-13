import { randomUUID } from 'node:crypto';

import { suiteError, PROMPT_TIMEOUT_MS, type PromptRequest, type PromptResponse } from '@suite/contracts';

import type { EventBus, OriginPort } from '../services';

type Kind = PromptRequest['kind'];
export type PromptRequestOf<K extends Kind> = Omit<Extract<PromptRequest, { kind: K }>, 'promptId'>;
export type PromptResponseOf<K extends Kind> = Extract<PromptResponse, { kind: K }>;

export interface PromptManager {
  /** Sends `prompt.request` to `origin` and waits for its answer (spec 02 §2.12). */
  ask<K extends Kind>(
    origin: OriginPort,
    request: PromptRequestOf<K>,
    signal?: AbortSignal,
  ): Promise<PromptResponseOf<K>>;
  /** `prompts.respond`: NOT_FOUND unless `origin` has an open prompt with this id; INVALID_INPUT for the wrong kind. */
  respond(origin: OriginPort, promptId: string, response: PromptResponse): void;
  /** Cancels every open prompt of a window that went away. */
  cancelForOrigin(origin: OriginPort): void;
}

interface Pending {
  kind: Kind;
  origin: OriginPort;
  settle(response: PromptResponse): void;
  cancel(code: 'CANCELLED' | 'PROMPT_CANCELLED', message: string): void;
}

/**
 * Prompts in the middle of an operation (spec 01 §4.7–4.8, 02 §2.12). A prompt goes only to the window whose request
 * caused it, and ends with its answer, after PROMPT_TIMEOUT_MS, when the operation is aborted, or when the window
 * goes away. Behaviour mirrors mock-core's PromptStore.
 */
export function createPromptManager(deps: { events: EventBus; timeoutMs?: number }): PromptManager {
  const { events } = deps;
  const timeoutMs = deps.timeoutMs ?? PROMPT_TIMEOUT_MS;
  const pending = new Map<string, Pending>();

  return {
    ask<K extends Kind>(origin: OriginPort, request: PromptRequestOf<K>, signal?: AbortSignal) {
      if (signal?.aborted) return Promise.reject(suiteError('CANCELLED', 'Cancelled'));
      const promptId = randomUUID();
      return new Promise<PromptResponseOf<K>>((resolve, reject) => {
        const finish = (): boolean => {
          if (!pending.delete(promptId)) return false;
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          return true;
        };
        const cancel = (code: 'CANCELLED' | 'PROMPT_CANCELLED', message: string): void => {
          if (!finish()) return;
          events.toOrigin(origin, 'prompt.cancelled', { promptId });
          reject(suiteError(code, message));
        };
        const onAbort = (): void => cancel('CANCELLED', 'Cancelled');
        const timer = setTimeout(() => cancel('PROMPT_CANCELLED', 'Nobody answered the prompt'), timeoutMs);
        signal?.addEventListener('abort', onAbort, { once: true });
        pending.set(promptId, {
          kind: request.kind,
          origin,
          cancel,
          settle: (response) => {
            if (finish()) resolve(response as PromptResponseOf<K>);
          },
        });
        events.toOrigin(origin, 'prompt.request', { ...request, promptId } as unknown as PromptRequest);
      });
    },

    respond(origin, promptId, response) {
      const open = pending.get(promptId);
      if (!open || open.origin.id !== origin.id) throw suiteError('NOT_FOUND', `No open prompt ${promptId}`);
      if (open.kind !== response.kind)
        throw suiteError('INVALID_INPUT', `Prompt ${promptId} expects a ${open.kind} response`);
      open.settle(response);
    },

    cancelForOrigin(origin) {
      for (const open of [...pending.values()])
        if (open.origin.id === origin.id) open.cancel('PROMPT_CANCELLED', 'The window closed');
    },
  };
}

import { randomUUID } from 'node:crypto';

import { brand } from '@suite/brand';
import {
  suiteError,
  PROMPT_TIMEOUT_MS,
  type PromptRequest,
  type PromptResponse,
  type SuiteErrorException,
} from '@suite/contracts';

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
  /**
   * WP 5.18 (plan §3.2.4): `origin` has no window to answer in (an MCP bridge client), so `ask` refuses at once with the
   * error the prompt stood for, rather than wait PROMPT_TIMEOUT_MS. Returns the function that ends it.
   */
  withoutPrompts(origin: OriginPort): () => void;
}

/** The error a prompt stands for when nobody can answer it, with what to do in the app instead. */
function unanswerable(kind: Kind): SuiteErrorException {
  switch (kind) {
    case 'secret':
    case 'keyboardInteractive':
      return suiteError('SECRET_UNAVAILABLE', 'This connection needs a password that isn’t saved', {
        hint: `Connect once in ${brand.name} and save the password.`,
      });
    case 'hostKey':
      return suiteError('SSH_HOST_KEY_UNKNOWN', 'The SSH host key hasn’t been accepted yet', {
        hint: `Connect once in ${brand.name} and accept the host key.`,
      });
    case 'confirm':
      return suiteError('READ_ONLY_VIOLATION', 'This needs a person to confirm it', {
        hint: `Do it in ${brand.name}, where you can confirm.`,
        data: { reason: 'needsPrompt' },
      });
  }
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
  const headless = new Set<string>();

  return {
    ask<K extends Kind>(origin: OriginPort, request: PromptRequestOf<K>, signal?: AbortSignal) {
      if (signal?.aborted) return Promise.reject(suiteError('CANCELLED', 'Cancelled'));
      if (headless.has(origin.id)) return Promise.reject(unanswerable(request.kind));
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

    withoutPrompts(origin) {
      headless.add(origin.id);
      return () => headless.delete(origin.id);
    },
  };
}

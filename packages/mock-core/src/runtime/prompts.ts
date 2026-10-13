import { suiteError, PROMPT_TIMEOUT_MS, type PromptRequest, type PromptResponse } from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import type { MockState } from './state';

type Kind = PromptRequest['kind'];
type RequestOf<K extends Kind> = Omit<Extract<PromptRequest, { kind: K }>, 'promptId'>;
type ResponseOf<K extends Kind> = Extract<PromptResponse, { kind: K }>;

interface Pending {
  kind: Kind;
  origin: OriginPort;
  settle(response: PromptResponse): void;
}

/** Prompts sent to a window (spec 02 §2.12), answered with prompts.respond. */
export class PromptStore {
  private readonly pending = new Map<string, Pending>();

  constructor(private readonly mock: MockState) {}

  /** Sends `prompt.request` to `origin` and waits for the answer; cancels on abort or after 5 minutes. */
  ask<K extends Kind>(
    origin: OriginPort,
    request: RequestOf<K>,
    signal?: AbortSignal,
  ): Promise<ResponseOf<K>> {
    const promptId = this.mock.runtimeId('prompt');
    return new Promise<ResponseOf<K>>((resolve, reject) => {
      const cancel = (code: 'CANCELLED' | 'PROMPT_CANCELLED', message: string): void => {
        if (!this.pending.delete(promptId)) return;
        clearTimeout(timer);
        this.mock.events.toOrigin(origin, 'prompt.cancelled', { promptId });
        reject(suiteError(code, message));
      };
      const timer = setTimeout(
        () => cancel('PROMPT_CANCELLED', 'Nobody answered the prompt'),
        PROMPT_TIMEOUT_MS,
      );
      signal?.addEventListener('abort', () => cancel('CANCELLED', 'Cancelled'), { once: true });
      this.pending.set(promptId, {
        kind: request.kind,
        origin,
        settle: (response) => {
          clearTimeout(timer);
          resolve(response as ResponseOf<K>);
        },
      });
      this.mock.events.toOrigin(origin, 'prompt.request', {
        ...request,
        promptId,
      } as unknown as PromptRequest);
    });
  }

  respond(promptId: string, response: PromptResponse): void {
    const pending = this.pending.get(promptId);
    if (!pending) throw suiteError('NOT_FOUND', `No open prompt ${promptId}`);
    if (pending.kind !== response.kind)
      throw suiteError('INVALID_INPUT', `Prompt ${promptId} expects a ${pending.kind} response`);
    this.pending.delete(promptId);
    pending.settle(response);
  }
}

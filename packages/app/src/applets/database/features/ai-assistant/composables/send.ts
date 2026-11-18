import {
  toSuiteError,
  type AiBlocked,
  type AiContextPreview,
  type AiRequest,
  type SuiteError,
} from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { shallowRef } from 'vue';

import type { QueryEditorHandle } from '#app/shell/types';
import { startCompletion, type Completion } from './completion';

// Sending one request (WP 5.17 plan §3.3.4, §3.4): the core builds the context from opted-in connections only and
// says whether it is blocked and whether the user must see it first; the context dialog shows it with Send and Cancel;
// then `ai.complete` sends exactly that context and the answer streams in.

export interface ReviewState {
  preview: AiContextPreview;
  /** `send`: Send or Cancel before a request goes; `view`: the context chip, Close only. */
  mode: 'send' | 'view';
  answer(send: boolean): void;
}

export type Outcome =
  | { kind: 'done'; text: string; truncated: boolean }
  | { kind: 'blocked'; blocked: AiBlocked }
  | { kind: 'failed'; error: SuiteError }
  | { kind: 'cancelled' };

export interface SendHooks {
  /** False once the box or panel that asked has gone (cancelled, replaced): the flow stops wherever it is. */
  alive(): boolean;
  preview(preview: AiContextPreview): void;
  started(completion: Completion): void;
  text(text: string): void;
}

/** A request about the tab's connection, database and schema; everything a task doesn't name is empty. */
export function requestFor(
  handle: QueryEditorHandle,
  parts: Pick<AiRequest, 'task'> & Partial<AiRequest>,
): AiRequest {
  return {
    providerId: null,
    prompt: '',
    connectionId: handle.connectionId,
    database: handle.database,
    schema: handle.schema,
    sql: null,
    error: null,
    plan: null,
    rows: null,
    ...parts,
  };
}

export function createSender(core: CoreClient) {
  const review = shallowRef<ReviewState | null>(null);

  /** Shows the context dialog; resolves true when the user chose Send. */
  function showReview(preview: AiContextPreview, mode: ReviewState['mode']): Promise<boolean> {
    review.value?.answer(false);
    return new Promise((resolve) => {
      const state: ReviewState = {
        preview,
        mode,
        answer: (send) => {
          if (review.value === state) review.value = null;
          resolve(send);
        },
      };
      review.value = state;
    });
  }

  /** Closes a Send-or-Cancel dialog as Cancel; one from the chip stays. */
  function cancelReview(): void {
    if (review.value?.mode === 'send') review.value.answer(false);
  }

  /** The context, reviewed when the core says so, then the completion. */
  async function send(request: AiRequest, hooks: SendHooks): Promise<Outcome> {
    let preview: AiContextPreview;
    try {
      preview = await core.ai.context({ request });
    } catch (cause) {
      return { kind: 'failed', error: toSuiteError(cause) };
    }
    if (!hooks.alive()) return { kind: 'cancelled' };
    hooks.preview(preview);
    if (preview.blocked !== null) return { kind: 'blocked', blocked: preview.blocked };
    if (preview.needsReview && !(await showReview(preview, 'send'))) return { kind: 'cancelled' };
    if (!hooks.alive()) return { kind: 'cancelled' };
    const completion = startCompletion(core, preview.hash, (text) => {
      if (hooks.alive()) hooks.text(text);
    });
    hooks.started(completion);
    const result = await completion.done;
    if (result.status === 'ok') return { kind: 'done', text: result.text, truncated: result.truncated };
    if (result.status === 'cancelled') return { kind: 'cancelled' };
    return { kind: 'failed', error: result.error ?? toSuiteError(new Error('The AI provider failed')) };
  }

  return { review, showReview, cancelReview, send };
}

export type Sender = ReturnType<typeof createSender>;

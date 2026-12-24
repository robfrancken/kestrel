import { shallowRef, type ShallowRef } from 'vue';

// Questions asked while a tab closes (WP 2.3 item 6: commit, roll back or cancel mid-transaction; database 1.x §6.1:
// save, don't save or cancel a modified file). The shell's dialog service has only two answers, so the feature
// shows its own dialogs (see feature.ts). Questions queue: one shows at a time.

export type CloseChoice = 'commit' | 'rollback' | 'cancel';

/** A question waiting for its answer: what was asked, plus an id for the dialog to key on. */
export type QueuedRequest<Q, A> = Q & { id: number; resolve(answer: A): void };

/** Questions answered one at a time by a feature dialog that reads `pending`. */
export interface QueuedPrompt<Q, A> {
  readonly pending: ShallowRef<QueuedRequest<Q, A> | null>;
  ask(question: Q): Promise<A>;
  answer(answer: A): void;
}

/** `onAsk` runs before each question, so the dialog can be mounted the first time it is needed. */
export function createQueuedPrompt<Q extends object, A>(onAsk?: () => void): QueuedPrompt<Q, A> {
  const pending: ShallowRef<QueuedRequest<Q, A> | null> = shallowRef(null);
  const queue: QueuedRequest<Q, A>[] = [];
  let next = 1;
  const show = (): void => {
    pending.value = queue[0] ?? null;
  };
  return {
    pending,
    ask: (question) =>
      new Promise((resolve) => {
        onAsk?.();
        queue.push({ ...question, id: next++, resolve });
        if (queue.length === 1) show();
      }),
    answer(answer) {
      const request = queue.shift();
      request?.resolve(answer);
      show();
    },
  };
}

export type ChoicePromptRequest<C extends string> = QueuedRequest<{ tabTitle: string }, C>;

export interface ChoicePrompt<C extends string> {
  readonly pending: ShallowRef<ChoicePromptRequest<C> | null>;
  ask(tabTitle: string): Promise<C>;
  answer(choice: C): void;
}

/** Closing a tab mid-transaction: the tab's title, and whether the app is quitting, which ends the transaction too. */
export interface CloseQuestion {
  tabTitle: string;
  quitting: boolean;
}
export type ClosePromptRequest = QueuedRequest<CloseQuestion, CloseChoice>;
export type ClosePrompt = QueuedPrompt<CloseQuestion, CloseChoice>;

export function createChoicePrompt<C extends string>(onAsk?: () => void): ChoicePrompt<C> {
  const queue = createQueuedPrompt<{ tabTitle: string }, C>(onAsk);
  return {
    pending: queue.pending,
    ask: (tabTitle) => queue.ask({ tabTitle }),
    answer: (choice) => queue.answer(choice),
  };
}

export const createClosePrompt = (onAsk?: () => void): ClosePrompt =>
  createQueuedPrompt<CloseQuestion, CloseChoice>(onAsk);

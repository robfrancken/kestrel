import { shallowRef, type ShallowRef } from 'vue';

// Closing a tab mid-transaction (WP 2.3 item 6, acceptance criterion 6): asks commit, roll back or cancel. The
// shell's dialog service has only two answers, so the feature shows its own dialog (see feature.ts).

export type CloseChoice = 'commit' | 'rollback' | 'cancel';

export interface ClosePromptRequest {
  id: number;
  tabTitle: string;
  resolve(choice: CloseChoice): void;
}

export interface ClosePrompt {
  readonly pending: ShallowRef<ClosePromptRequest | null>;
  ask(tabTitle: string): Promise<CloseChoice>;
  answer(choice: CloseChoice): void;
}

/** `onAsk` runs before each question, so the dialog can be mounted the first time it is needed. */
export function createClosePrompt(onAsk?: () => void): ClosePrompt {
  const pending = shallowRef<ClosePromptRequest | null>(null);
  const queue: ClosePromptRequest[] = [];
  let next = 1;
  const show = (): void => {
    pending.value = queue[0] ?? null;
  };
  return {
    pending,
    ask: (tabTitle) =>
      new Promise((resolve) => {
        onAsk?.();
        queue.push({ id: next++, tabTitle, resolve });
        if (queue.length === 1) show();
      }),
    answer(choice) {
      const request = queue.shift();
      request?.resolve(choice);
      show();
    },
  };
}

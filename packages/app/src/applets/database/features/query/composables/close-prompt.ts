import { shallowRef, type ShallowRef } from 'vue';

// Questions asked while a tab closes (WP 2.3 item 6: commit, roll back or cancel mid-transaction; database 1.x §6.1:
// save, don't save or cancel a modified file). The shell's dialog service has only two answers, so the feature
// shows its own dialogs (see feature.ts). Questions queue: one shows at a time.

export type CloseChoice = 'commit' | 'rollback' | 'cancel';

export interface ChoicePromptRequest<C extends string> {
  id: number;
  tabTitle: string;
  resolve(choice: C): void;
}

export interface ChoicePrompt<C extends string> {
  readonly pending: ShallowRef<ChoicePromptRequest<C> | null>;
  ask(tabTitle: string): Promise<C>;
  answer(choice: C): void;
}

export type ClosePromptRequest = ChoicePromptRequest<CloseChoice>;
export type ClosePrompt = ChoicePrompt<CloseChoice>;

/** `onAsk` runs before each question, so the dialog can be mounted the first time it is needed. */
export function createChoicePrompt<C extends string>(onAsk?: () => void): ChoicePrompt<C> {
  const pending = shallowRef<ChoicePromptRequest<C> | null>(null);
  const queue: ChoicePromptRequest<C>[] = [];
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

export const createClosePrompt = (onAsk?: () => void): ClosePrompt => createChoicePrompt<CloseChoice>(onAsk);

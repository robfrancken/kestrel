import {
  toSuiteError,
  type AiBlocked,
  type AiContextPreview,
  type StepSuggestion,
  type SuiteError,
} from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import type { FeatureContext } from '#app/shell/types';
import { readSuggestions } from '../composables/suggest';
import { useReviewStore } from './review';
import { useSessionStore } from './session';

// Suggest steps (review Phase 3 plan §3.2.4, WP 5.16): the core builds what would go to the AI, and the tester reads
// exactly that before anything goes (review.steps.suggest, always for review). Send sends that context by its hash
// (ai.complete); the answer streams back to this window and is read as at most 10 suggestions, shown as text. The tester
// adds the ones they want, each as their own step marked suggested. Nothing is added, answered or posted by itself.

export type SuggestPhase = 'closed' | 'loading' | 'blocked' | 'review' | 'asking' | 'answered' | 'failed';

/** Events that came before ai.complete answered the run's id. */
interface Run {
  id: string | null;
  text: string;
  early: { runId: string; text?: string; finished?: Finished }[];
  stop: () => void;
}

interface Finished {
  status: 'ok' | 'error' | 'cancelled';
  error: SuiteError | null;
}

export const useSuggestStore = defineStore('review.suggest', () => {
  const review = useReviewStore();
  const sessions = useSessionStore();

  /** AI is on: Suggest steps… shows only then, so a tester who doesn't use AI never sees it. */
  const available = shallowRef(false);
  const phase = shallowRef<SuggestPhase>('closed');
  const preview = shallowRef<AiContextPreview | null>(null);
  const blocked = shallowRef<AiBlocked | null>(null);
  const suggestions = shallowRef<StepSuggestion[]>([]);
  /** The titles added from this answer. */
  const added = shallowRef<ReadonlySet<string>>(new Set());
  const failure = shallowRef<SuiteError | null>(null);
  let run: Run | null = null;
  let asked = 0;

  function stopRun(): void {
    const going = run;
    run = null;
    if (!going) return;
    going.stop();
    if (going.id !== null)
      void review
        .context()
        .core.ai.cancel({ runId: going.id })
        .catch(() => undefined);
  }

  function reset(next: SuggestPhase): void {
    stopRun();
    phase.value = next;
    preview.value = null;
    blocked.value = null;
    suggestions.value = [];
    added.value = new Set();
    failure.value = null;
  }

  /** Suggest steps…: what would be sent, for the tester to read first. */
  async function ask(): Promise<void> {
    const session = sessions.session;
    if (!session) return;
    reset('loading');
    const mine = ++asked;
    try {
      const shown = await review.context().core.review.steps.suggest({ sessionId: session.id });
      if (mine !== asked || phase.value !== 'loading') return;
      preview.value = shown;
      blocked.value = shown.blocked;
      phase.value = shown.blocked === null ? 'review' : 'blocked';
    } catch (error) {
      if (mine !== asked) return;
      reset('closed');
      review.fail('review.suggest.error.preview', error);
    }
  }

  function finish(going: Run, finished: Finished): void {
    if (run !== going) return;
    going.stop();
    run = null;
    if (finished.status === 'cancelled') {
      phase.value = 'review';
      return;
    }
    if (finished.status === 'error') {
      failure.value = finished.error;
      phase.value = 'failed';
      return;
    }
    suggestions.value = readSuggestions(
      going.text,
      (sessions.session?.steps ?? []).map((step) => step.title),
    );
    phase.value = 'answered';
  }

  /** Send: exactly the context shown, once. */
  async function send(): Promise<void> {
    const shown = preview.value;
    if (!shown || phase.value !== 'review') return;
    const { core } = review.context();
    phase.value = 'asking';
    const offs: (() => void)[] = [];
    const going: Run = { id: null, text: '', early: [], stop: () => offs.forEach((off) => off()) };
    run = going;
    const ours = (runId: string): boolean => going.id === runId;
    offs.push(
      core.on('ai.delta', ({ runId, text }) => {
        if (going.id === null) going.early.push({ runId, text });
        else if (ours(runId)) going.text += text;
      }),
      core.on('ai.finished', ({ runId, status, error }) => {
        if (going.id === null) going.early.push({ runId, finished: { status, error } });
        else if (ours(runId)) finish(going, { status, error });
      }),
    );
    try {
      const { runId } = await core.ai.complete({ contextHash: shown.hash });
      going.id = runId;
      for (const event of going.early.filter((early) => early.runId === runId)) {
        if (event.text !== undefined) going.text += event.text;
        if (event.finished) finish(going, event.finished);
      }
      going.early = [];
    } catch (error) {
      if (run !== going) return;
      going.stop();
      run = null;
      failure.value = toSuiteError(error);
      phase.value = 'failed';
    }
  }

  /** Cancel while the answer comes: back to what would be sent, which a new Send asks for again. */
  function cancel(): void {
    if (phase.value !== 'asking') return;
    stopRun();
    void ask();
  }

  async function add(suggestion: StepSuggestion): Promise<void> {
    await sessions.addSuggested(suggestion);
    added.value = new Set([...added.value, suggestion.title]);
  }

  const close = (): void => reset('closed');

  /** Follows whether AI is on. Returns the function that stops. */
  function listen(ctx: FeatureContext): () => void {
    void ctx.core.ai.status().then(
      (status) => (available.value = status.enabled),
      () => (available.value = false),
    );
    const off = ctx.core.on('ai.changed', (status) => (available.value = status.enabled));
    return () => {
      off();
      stopRun();
    };
  }

  return {
    available,
    phase,
    preview,
    blocked,
    suggestions,
    added,
    failure,
    ask,
    send,
    cancel,
    add,
    close,
    listen,
  };
});

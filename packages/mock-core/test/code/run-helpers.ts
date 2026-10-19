import type { CodeRunEvent, CoreEvents } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';

import { PROJECT_IDS } from '#mock-core/testing';
import { until } from '../helpers';

// Shared by the code applet's run tests: recording a window's run events and answering its prompts.

export const SHOP = PROJECT_IDS.shop;

export type CodeRunParams = Parameters<CoreClient['code']['run']>[0];

export type Seen =
  | { name: 'event'; runId: string; event: CodeRunEvent }
  | ({ name: 'finished' } & CoreEvents['code.run.finished']);

/** Records a window's code.run.* events in order. */
export function watch(core: CoreClient): Seen[] {
  const seen: Seen[] = [];
  core.on('code.run.event', (p) => seen.push({ name: 'event', ...p }));
  core.on('code.run.finished', (p) => seen.push({ name: 'finished', ...p }));
  return seen;
}

export const eventsOf = (seen: Seen[]): CodeRunEvent[] =>
  seen.flatMap((s) => (s.name === 'event' ? [s.event] : []));
export const finishedOf = (seen: Seen[]) => seen.find((s) => s.name === 'finished');

/** The prompts a window was asked, answered with `confirmed` (and the expected text when typed). */
export function answerPrompts(core: CoreClient, confirmed = true): CoreEvents['prompt.request'][] {
  const asked: CoreEvents['prompt.request'][] = [];
  core.on('prompt.request', (prompt) => {
    asked.push(prompt);
    if (prompt.kind !== 'confirm') return;
    void core.prompts.respond({
      promptId: prompt.promptId,
      response: {
        kind: 'confirm',
        confirmed,
        ...(prompt.typed ? { typedText: prompt.typed.expected } : {}),
      },
    });
  });
  return asked;
}

/** Starts a run and waits for its code.run.finished. */
export async function runToEnd(core: CoreClient, params: CodeRunParams) {
  const seen = watch(core);
  const { runId } = await core.code.run(params);
  await until(() => finishedOf(seen) !== undefined);
  return { runId, events: eventsOf(seen), finished: finishedOf(seen)!, seen };
}

/** A run of `code` in one of shop's environments. */
export const inShop = (
  environmentKey: string,
  code: string,
  extra: Partial<CodeRunParams> = {},
): CodeRunParams => ({ code, projectId: SHOP, environmentKey, level: 'write', ...extra });

export const statusCodes = (events: CodeRunEvent[]): string[] =>
  events.map((e) => (e.type === 'status' ? `status:${e.code}` : e.type));

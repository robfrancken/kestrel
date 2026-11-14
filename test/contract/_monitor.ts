import { CORE_EVENTS, type CoreEventName, type CoreEvents } from '@suite/contracts';
import { createMockCore, type ScenarioName } from '@suite/mock-core';
import type { CoreClient } from '@suite/rpc';
import { onTestFinished } from 'vitest';

import type { ContractContext } from './_harness';

// The monitor contract files' helpers (monitor.contract.ts, monitor-phase2.contract.ts): windows on the mock's monitor
// scenario, a watched server's id, and the events a window receives.

export interface MonitorWindows {
  core: CoreClient;
  /** Another window on the same instance. */
  other: () => CoreClient;
}

/** Windows on the mock's monitor scenario; on the core, the target's own (nothing is watched there). */
export function monitorWindows(ctx: ContractContext, scenario: ScenarioName = 'monitor'): MonitorWindows {
  if (ctx.target !== 'mock') return { core: ctx.core, other: () => ctx.openWindow('other') };
  const mock = createMockCore({ scenario, validateResults: true });
  onTestFinished(() => mock.close());
  return {
    core: mock.createClient({ windowId: 'contract', validateResults: true }),
    other: () => mock.createClient({ windowId: 'other', validateResults: true }),
  };
}

/** The watched server's id, by name. */
export async function watchedId(core: CoreClient, name: string): Promise<string> {
  const found = (await core.monitor.servers.list({})).watched.find((server) => server.name === name);
  if (!found) throw new Error(`${name} isn't watched`);
  return found.serverId;
}

/** The next `event` matching `where`, checked against the catalogue's schema; rejects after `timeoutMs`. */
export function eventWhere<E extends CoreEventName>(
  core: CoreClient,
  event: E,
  where: (payload: CoreEvents[E]) => boolean,
  timeoutMs = 4000,
): Promise<CoreEvents[E]> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(new Error(`No matching ${event} event within ${timeoutMs} ms`));
    }, timeoutMs);
    const off = core.on(event, (payload) => {
      const parsed = CORE_EVENTS[event].payload.parse(payload) as CoreEvents[E];
      if (!where(parsed)) return;
      clearTimeout(timer);
      off();
      resolve(parsed);
    });
  });
}

/** The events of `event` the window receives while `run` and then `ms` more pass. */
export async function eventsDuring<E extends CoreEventName>(
  core: CoreClient,
  event: E,
  ms: number,
  run: () => Promise<unknown> = () => Promise.resolve(),
): Promise<CoreEvents[E][]> {
  const seen: CoreEvents[E][] = [];
  const off = core.on(event, (payload) =>
    seen.push(CORE_EVENTS[event].payload.parse(payload) as CoreEvents[E]),
  );
  await run();
  await new Promise((resolve) => setTimeout(resolve, ms));
  off();
  return seen;
}

/** Answers every confirm prompt this window gets, typed ones with their expected text; returns the unsubscribe. */
export const answerConfirms = (core: CoreClient): (() => void) =>
  core.on('prompt.request', (prompt) => {
    if (prompt.kind === 'confirm')
      void core.prompts.respond({
        promptId: prompt.promptId,
        response: {
          kind: 'confirm',
          confirmed: true,
          ...(prompt.typed ? { typedText: prompt.typed.expected } : {}),
        },
      });
  });

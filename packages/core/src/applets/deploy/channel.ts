import {
  DEPLOY_OUTPUT_EVENT_MAX_BYTES,
  type DeployRunSummary,
  type DeployStep,
  type EventPayload,
  type RoutedEvent,
} from '@suite/contracts';

import type { EventBus, OriginPort } from '#core/services';
import { chunksUtf8 } from './text';

// What a run tells the windows (deploy applet design §3.8): `deploy.run.changed` to every window, at most 4 a second
// per run with the latest state always sent last; output and step events to the window that started the run and the
// windows that watch it, output batched at most 10 a second and flushed before each step event, so a step's lines
// always arrive before its end.

export interface RunChannel {
  watch(origin: OriginPort): void;
  unwatch(originId: string): void;
  /** A window went away: nothing more is sent to it. */
  release(originId: string): void;
  changed(): void;
  step(step: DeployStep): void;
  output(stepId: string | null, text: string): void;
  /** Sends what is waiting now: the batched output and the latest state. */
  flush(): void;
}

export interface ChannelTiming {
  /** The least time between two deploy.run.changed of one run. */
  changedMs: number;
  /** How long output waits to be batched. */
  outputMs: number;
}

export const CHANNEL_TIMING: ChannelTiming = { changedMs: 250, outputMs: 100 };

export function createRunChannel(input: {
  events: EventBus;
  deployId: string;
  origin: OriginPort | null;
  summary: () => DeployRunSummary;
  timing?: ChannelTiming;
}): RunChannel {
  const { events, deployId } = input;
  const timing = input.timing ?? CHANNEL_TIMING;
  const windows = new Map<string, OriginPort>();
  if (input.origin) windows.set(input.origin.id, input.origin);
  let lastChanged = 0;
  let changedTimer: NodeJS.Timeout | null = null;
  let pending: { stepId: string | null; text: string } | null = null;
  let outputTimer: NodeJS.Timeout | null = null;

  const toWindows = <E extends RoutedEvent>(event: E, payload: EventPayload<E>): void => {
    for (const origin of windows.values()) events.toOrigin(origin, event, payload);
  };

  const sendChanged = (): void => {
    if (changedTimer) clearTimeout(changedTimer);
    changedTimer = null;
    lastChanged = Date.now();
    events.broadcast('deploy.run.changed', { run: input.summary() });
  };

  const flushOutput = (): void => {
    if (outputTimer) clearTimeout(outputTimer);
    outputTimer = null;
    if (pending === null) return;
    const { stepId, text } = pending;
    pending = null;
    for (const chunk of chunksUtf8(text, DEPLOY_OUTPUT_EVENT_MAX_BYTES))
      toWindows('deploy.run.output', { deployId, stepId, text: chunk });
  };

  return {
    watch(origin) {
      windows.set(origin.id, origin);
    },
    unwatch(originId) {
      if (originId !== input.origin?.id) windows.delete(originId);
    },
    release(originId) {
      windows.delete(originId);
    },
    changed() {
      const wait = lastChanged + timing.changedMs - Date.now();
      if (wait <= 0 && changedTimer === null) sendChanged();
      else changedTimer ??= setTimeout(sendChanged, Math.max(0, wait));
    },
    step(step) {
      flushOutput();
      toWindows('deploy.run.step', { deployId, step: { ...step } });
    },
    output(stepId, text) {
      if (text === '') return;
      if (pending !== null && pending.stepId !== stepId) flushOutput();
      pending = pending === null ? { stepId, text } : { stepId, text: pending.text + text };
      if (Buffer.byteLength(pending.text, 'utf8') >= DEPLOY_OUTPUT_EVENT_MAX_BYTES) flushOutput();
      else outputTimer ??= setTimeout(flushOutput, timing.outputMs);
    },
    flush() {
      flushOutput();
      if (changedTimer !== null) sendChanged();
    },
  };
}

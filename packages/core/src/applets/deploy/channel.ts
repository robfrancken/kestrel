import { DEPLOY_OUTPUT_EVENT_MAX_BYTES, type DeployRunSummary, type DeployStep } from '@suite/contracts';

import type { EventBus, OriginPort } from '#core/services';
import { chunksUtf8 } from './text';

// What a run tells the windows (deploy applet design §3.8): `deploy.run.changed` to every window, at most 4 a second
// per run with the latest state always sent last; output and step events to the window that started the run and the
// windows that watch it, output batched at most 10 a second and flushed before each step event, so a step's lines
// always arrive before its end. A server job (deploy Phase 2 plan §5.6) tells its windows the same way. A run on several
// Servers (§3.7) names the Server of each step and output event, its `source`, but the migrate Server's.

/** What a run or a server job tells the windows. `S` is its step; `source`, where it ran when that isn't the default. */
export interface EventChannel<S extends { id: string }> {
  watch(origin: OriginPort): void;
  unwatch(originId: string): void;
  /** A window went away: nothing more is sent to it. */
  release(originId: string): void;
  changed(): void;
  step(step: S, source?: string): void;
  output(stepId: S['id'] | null, text: string, source?: string): void;
  /** Sends what is waiting now: the batched output and the latest state. */
  flush(): void;
}

export type RunChannel = EventChannel<DeployStep>;

export interface ChannelTiming {
  /** The least time between two `changed` events of one run. */
  changedMs: number;
  /** How long output waits to be batched. */
  outputMs: number;
}

export const CHANNEL_TIMING: ChannelTiming = { changedMs: 250, outputMs: 100 };

/**
 * The throttling and batching both channels share: `send.changed` to every window, `send.step` and `send.output` to
 * the window that started it (while open) and the ones that watch it, output in pieces of at most `outputMaxBytes`.
 */
export function createEventChannel<S extends { id: string }>(input: {
  origin: OriginPort | null;
  outputMaxBytes: number;
  send: {
    changed(): void;
    step(origin: OriginPort, step: S, source: string | undefined): void;
    output(origin: OriginPort, stepId: S['id'] | null, text: string, source: string | undefined): void;
  };
  timing?: ChannelTiming;
}): EventChannel<S> {
  const { send } = input;
  const timing = input.timing ?? CHANNEL_TIMING;
  const windows = new Map<string, OriginPort>();
  if (input.origin) windows.set(input.origin.id, input.origin);
  let lastChanged = 0;
  let changedTimer: NodeJS.Timeout | null = null;
  let pending: { stepId: S['id'] | null; text: string; source: string | undefined } | null = null;
  let outputTimer: NodeJS.Timeout | null = null;

  const sendChanged = (): void => {
    if (changedTimer) clearTimeout(changedTimer);
    changedTimer = null;
    lastChanged = Date.now();
    send.changed();
  };

  const flushOutput = (): void => {
    if (outputTimer) clearTimeout(outputTimer);
    outputTimer = null;
    if (pending === null) return;
    const { stepId, text, source } = pending;
    pending = null;
    for (const chunk of chunksUtf8(text, input.outputMaxBytes))
      for (const origin of windows.values()) send.output(origin, stepId, chunk, source);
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
    step(step, source) {
      flushOutput();
      for (const origin of windows.values()) send.step(origin, step, source);
    },
    output(stepId, text, source) {
      if (text === '') return;
      if (pending !== null && (pending.stepId !== stepId || pending.source !== source)) flushOutput();
      pending = pending === null ? { stepId, text, source } : { stepId, text: pending.text + text, source };
      if (Buffer.byteLength(pending.text, 'utf8') >= input.outputMaxBytes) flushOutput();
      else outputTimer ??= setTimeout(flushOutput, timing.outputMs);
    },
    flush() {
      flushOutput();
      if (changedTimer !== null) sendChanged();
    },
  };
}

export function createRunChannel(input: {
  events: EventBus;
  deployId: string;
  origin: OriginPort | null;
  summary: () => DeployRunSummary;
  timing?: ChannelTiming;
}): RunChannel {
  const { events, deployId } = input;
  return createEventChannel<DeployStep>({
    origin: input.origin,
    outputMaxBytes: DEPLOY_OUTPUT_EVENT_MAX_BYTES,
    send: {
      changed: () => events.broadcast('deploy.run.changed', { run: input.summary() }),
      step: (origin, step, serverId) =>
        events.toOrigin(origin, 'deploy.run.step', {
          deployId,
          step: { ...step },
          ...(serverId === undefined ? {} : { serverId }),
        }),
      output: (origin, stepId, text, serverId) =>
        events.toOrigin(origin, 'deploy.run.output', {
          deployId,
          stepId,
          text,
          ...(serverId === undefined ? {} : { serverId }),
        }),
    },
    ...(input.timing ? { timing: input.timing } : {}),
  });
}

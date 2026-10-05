import type { BroadcastEvent, EventPayload, RoutedEvent } from '@suite/contracts';

import type { EventBus, Logger, OriginPort } from '../../src/services';

// Test doubles shared by the runtime tests.

export interface SentEvent {
  /** A window's connection id, or 'all' for a broadcast. */
  to: string;
  event: string;
  payload: unknown;
}

/** An EventBus that records what it sends. */
export function recordingEvents(): EventBus & { sent: SentEvent[]; of(event: string): SentEvent[] } {
  const sent: SentEvent[] = [];
  return {
    sent,
    of: (event) => sent.filter((e) => e.event === event),
    broadcast<E extends BroadcastEvent>(event: E, payload: EventPayload<E>) {
      sent.push({ to: 'all', event, payload });
    },
    toOrigin<E extends RoutedEvent>(origin: OriginPort, event: E, payload: EventPayload<E>) {
      sent.push({ to: origin.id, event, payload });
    },
  };
}

/** A logger that keeps every line, so tests can scan it for secrets. */
export function recordingLogger(): Logger & { lines: string[] } {
  const lines: string[] = [];
  const log =
    (level: string) =>
    (message: string, fields?: Record<string, unknown>): void => {
      lines.push(JSON.stringify({ level, message, fields }));
    };
  return { lines, error: log('error'), warn: log('warn'), info: log('info'), debug: log('debug') };
}

export const windowA: OriginPort = { id: 'c1', windowId: 'a' };
export const windowB: OriginPort = { id: 'c2', windowId: 'b' };

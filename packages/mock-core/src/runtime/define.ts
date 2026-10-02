import type {
  CORE_METHODS,
  CoreMethodName,
  EventPayload,
  ParsedParamsOf,
  ResultOf,
  RoutedEvent,
} from '@freetable/contracts';
import type { OriginPort } from '@freetable/rpc';

import type { MockState } from './state';

// Mock handler files (spec 01 §3.2): each file in src/handlers/ default-exports defineMockHandlers({ … }).

export interface MockContext {
  mock: MockState;
  /** Aborted when the client cancels the request or disconnects. */
  signal: AbortSignal;
  /** The window that sent the request. */
  origin: OriginPort;
  /** Sends an origin-routed event to that window. */
  emit<E extends RoutedEvent>(event: E, payload: EventPayload<E>): void;
}

type Methods = typeof CORE_METHODS;
type Returned<R> = [R] extends [null] ? R | void : R;

export type MockHandler<M extends CoreMethodName> = (
  params: ParsedParamsOf<Methods, M>,
  ctx: MockContext,
) => Returned<ResultOf<Methods, M>> | Promise<Returned<ResultOf<Methods, M>>>;

export type MockHandlerMap = { [M in CoreMethodName]?: MockHandler<M> };

export function defineMockHandlers(handlers: MockHandlerMap): MockHandlerMap {
  return handlers;
}

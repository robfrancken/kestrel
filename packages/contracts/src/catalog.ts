import { z } from 'zod';

// The shape of the RPC catalogs (spec 02 §5): method name → params and result schemas; event name → payload schema
// and routing. @freetable/rpc derives its typed client and server from these.

export interface MethodSpec<P extends z.ZodType = z.ZodType, R extends z.ZodType = z.ZodType> {
  params: P;
  result: R;
  /** The work package that implements the method in the core (spec 02 §5, "Impl"). */
  impl: string;
}

export type EventRouting = 'broadcast' | 'origin';

export interface EventSpec<P extends z.ZodType = z.ZodType, R extends EventRouting = EventRouting> {
  payload: P;
  routing: R;
}

export type MethodCatalog = Record<string, MethodSpec>;
export type EventCatalog = Record<string, EventSpec>;

/** Params of a method that takes none: the client sends nothing. */
export const NoParams = z.undefined();
/** Result of a method that returns nothing: `void`, sent as null (spec 02 §1). */
export const VoidResult = z.null();

export const method = <P extends z.ZodType, R extends z.ZodType>(
  params: P,
  result: R,
  impl: string,
): MethodSpec<P, R> => ({
  params,
  result,
  impl,
});

export const event = <P extends z.ZodType, R extends EventRouting>(
  payload: P,
  routing: R,
): EventSpec<P, R> => ({
  payload,
  routing,
});

/** What a client passes. */
export type ParamsOf<C extends MethodCatalog, M extends keyof C> = z.input<C[M]['params']>;
/** What a handler receives, after the server has parsed the params. */
export type ParsedParamsOf<C extends MethodCatalog, M extends keyof C> = z.output<C[M]['params']>;
export type ResultOf<C extends MethodCatalog, M extends keyof C> = z.output<C[M]['result']>;
export type PayloadOf<C extends EventCatalog, E extends keyof C> = z.output<C[E]['payload']>;

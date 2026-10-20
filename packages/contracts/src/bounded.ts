import { z } from 'zod';

/** A server-side list capped at a limit; `truncated` says the server had more (v1's precedent: SchemaInfo). */
export interface BoundedList<T> {
  items: T[];
  truncated: boolean;
}

export function boundedList<T extends z.ZodType>(item: T, max: number) {
  return z.object({ items: z.array(item).max(max), truncated: z.boolean() });
}

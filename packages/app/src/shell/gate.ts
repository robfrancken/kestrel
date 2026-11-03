import type { ContextKeys } from './types';

/** One condition a command needs, and the i18n key of the reason the palette shows while it fails. */
export type GateCheck = readonly [test: (ctx: ContextKeys) => boolean, reason: string];

/**
 * A command's `when` and `whyNot` from one list of checks, so the reason always matches (UI clarity audit 2, item 33):
 * `when` passes while every check does, and `whyNot` names the first that fails, else null. The checks run in order
 * and stop at the first that fails, as `a && b` would.
 */
export function gate(...checks: GateCheck[]): {
  when: (ctx: ContextKeys) => boolean;
  whyNot: (ctx: ContextKeys) => string | null;
} {
  const whyNot = (ctx: ContextKeys): string | null => checks.find(([test]) => !test(ctx))?.[1] ?? null;
  return { when: (ctx) => whyNot(ctx) === null, whyNot };
}

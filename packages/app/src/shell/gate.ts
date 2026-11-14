import type { CommandReason, ContextKeys } from './types';

/**
 * One condition a command needs, the i18n key of the reason the palette shows while it fails, and that key's params,
 * each an i18n key itself (a command's title, say).
 */
export type GateCheck = readonly [
  test: (ctx: ContextKeys) => boolean,
  reason: string,
  params?: Readonly<Record<string, string>>,
];

/**
 * A command's `when` and `whyNot` from one list of checks, so the reason always matches (UI clarity audit 2, item 33):
 * `when` passes while every check does, and `whyNot` names the first that fails, else null. The checks run in order
 * and stop at the first that fails, as `a && b` would.
 */
export function gate(...checks: GateCheck[]): {
  when: (ctx: ContextKeys) => boolean;
  whyNot: (ctx: ContextKeys) => CommandReason | null;
} {
  const whyNot = (ctx: ContextKeys): CommandReason | null => {
    const failed = checks.find(([test]) => !test(ctx));
    if (failed === undefined) return null;
    const [, key, params] = failed;
    return params === undefined ? key : { key, params };
  };
  return { when: (ctx) => whyNot(ctx) === null, whyNot };
}

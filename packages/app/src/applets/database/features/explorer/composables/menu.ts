import type { MenuContext, MenuContribution } from '#app/shell/types';

// The object context menu (WP 2.1 item 5, spec NAV-3): every feature's `objectContext` contributions, the
// explorer's own among them. Entries whose command isn't registered (its feature isn't built yet), isn't active in
// this applet, or whose `when` says no are left out; one whose `disabledReason` gives a reason shows disabled (hunt 8
// D6). Sorted by group, then order; groups are separated. While several objects are selected (`target.refs`), only the
// entries marked `multiple` show, and only then.

export interface MenuEntry {
  command: string;
  /** The label: the contribution's title, or the command's (an i18n key either way, resolved by `title`). */
  label: string;
  args: unknown;
  group: string;
  /** The i18n key of why the entry can't be chosen now, or null when it can. */
  disabledReason: string | null;
}

export function objectMenu(
  contributions: readonly MenuContribution[],
  deps: {
    exists(commandId: string): boolean;
    inScope(commandId: string): boolean;
    context: MenuContext;
    /** The resolved label for a contribution. */
    title(commandId: string, override?: string): string;
  },
): (MenuEntry | 'separator')[] {
  const several = (deps.context.target?.refs?.length ?? 0) > 1;
  const entries = contributions
    .filter(
      (m) =>
        m.menu === 'objectContext' &&
        (m.multiple ?? false) === several &&
        deps.exists(m.command) &&
        deps.inScope(m.command) &&
        (m.when?.(deps.context) ?? true),
    )
    .sort((a, b) => (a.group ?? '').localeCompare(b.group ?? '') || (a.order ?? 0) - (b.order ?? 0));
  const result: (MenuEntry | 'separator')[] = [];
  let group: string | undefined;
  for (const m of entries) {
    if (result.length > 0 && (m.group ?? '') !== group) result.push('separator');
    group = m.group ?? '';
    result.push({
      command: m.command,
      label: deps.title(m.command, m.title),
      args: m.args?.(deps.context),
      group,
      disabledReason: m.disabledReason?.(deps.context) ?? null,
    });
  }
  return result;
}

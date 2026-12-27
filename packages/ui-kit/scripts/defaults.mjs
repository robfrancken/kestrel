// Design-language design §2.2–§2.4: fields sit on surface-1 with a line-strong outline; menus, popovers and the
// select list take the card radius; keycaps are outlined mono caps (in the primary's foreground on a primary fill,
// such as a primary button's shortcut); tabs are underlined by the selection bar; a toggle group's selected item is raised
// like a segmented tab (lib/variants.ts SEGMENTED_ITEM: the surface, a hairline ring and the full text, the others in
// text-2).
const FIELD = 'border-line-strong bg-surface-1 dark:bg-surface-1';
const MENU = 'rounded-xl';
const ON_PRIMARY = '[.bg-primary_&]:border-primary-foreground/30 [.bg-primary_&]:text-primary-foreground';
// The UI polish pass (2026-12-24): in dark themes a cap's outline reaches 3:1 against its button (line-strong and the
// primary's foreground at 30% gave 1.4–2:1).
const KBD_DARK = 'dark:border-text-3/70 dark:[.bg-primary_&]:border-primary-foreground/50';

/**
 * App-wide wrapper defaults for the app's dense desktop UI (spec 03 §2.3).
 * Every entry is explained in src/common/DEFAULTS.md and checked by the generated family tests.
 * `props` values are TypeScript source text; `class` is prepended to the consumer's class, which wins on conflicts.
 * @type {Readonly<Record<string, { props?: Readonly<Record<string, string>>, class?: string }>>}
 */

export const WRAPPER_DEFAULTS = {
  CommonButton: { props: { size: "'sm'" } },
  // The UI polish pass (2026-12-24): no Chromium clear button in a search field; a field with one draws its own.
  CommonInput: { class: `h-8 ${FIELD} [&::-webkit-search-cancel-button]:hidden` },
  CommonTextarea: { class: FIELD },
  CommonNativeSelect: { class: `h-8 py-0 ${FIELD}` },
  CommonInputGroup: { class: FIELD },
  CommonSelectTrigger: { props: { size: "'sm'" }, class: `${FIELD} dark:hover:bg-surface-3` },
  CommonToggle: { props: { size: "'sm'" } },
  CommonToggleGroup: { props: { size: "'sm'" } },
  CommonToggleGroupItem: {
    class: [
      'text-text-2 hover:text-text data-[state=on]:bg-background data-[state=on]:text-text',
      'data-[state=on]:shadow-[0_0_0_1px_var(--border),0_1px_2px_var(--line-faint)] dark:data-[state=on]:bg-surface-3',
    ].join(' '),
  },
  CommonSonner: { props: { position: "'bottom-right'" } },
  CommonDropdownMenuContent: { class: MENU },
  CommonDropdownMenuSubContent: { class: MENU },
  CommonContextMenuContent: { class: MENU },
  CommonContextMenuSubContent: { class: MENU },
  CommonMenubarContent: { class: MENU },
  CommonMenubarSubContent: { class: MENU },
  CommonPopoverContent: { class: MENU },
  CommonHoverCardContent: { class: MENU },
  CommonSelectContent: { class: MENU },
  CommonKbd: {
    class: `border border-line-strong bg-transparent font-mono text-caption text-text-2 ${ON_PRIMARY} ${KBD_DARK}`,
  },
  CommonTabsList: { class: 'h-auto gap-1 rounded-none border-b bg-transparent p-0' },
  // UI hunt 3 (#9): a panel is a Tab stop; shadcn's `outline-none` left it unmarked. The ring sits inside its edge, as
  // its container clips what lies outside.
  CommonTabsContent: { class: 'focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/50' },
  CommonTabsTrigger: {
    class: [
      'rounded-none border-0 border-b-2 border-transparent bg-transparent text-text-2 shadow-none',
      'data-[state=active]:border-selection-bar data-[state=active]:bg-transparent data-[state=active]:text-text',
      'data-[state=active]:shadow-none dark:text-text-2 dark:data-[state=active]:border-selection-bar',
      'dark:data-[state=active]:bg-transparent dark:data-[state=active]:text-text',
    ].join(' '),
  },
  CommonSkeleton: { class: 'bg-surface-3' },
  CommonSpinner: { class: 'text-text-3' },
};

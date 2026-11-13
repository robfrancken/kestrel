// The design language's destructive look (design-language design DL2): a soft danger fill, danger text and a faint
// danger outline, never white on red. CommonButton and CommonBadge draw their destructive variant with it.
export const SOFT_DANGER = 'border-danger/30 bg-danger-soft text-danger dark:bg-danger-soft';

// The v2 card (UI design pass §1b): white, the shape's card radius (rounded-xl: --suite-radius-card, 7px crisp, 16px
// soft), a hairline ring and a soft shadow; in dark mode it sits on --card with the ring and no shadow. CommonCard, the
// stat tile and the list card draw it.
export const CARD_V2 =
  'rounded-xl border-0 bg-background shadow-[0_0_0_1px_var(--border),0_1px_3px_var(--line-faint)] dark:bg-card dark:shadow-[0_0_0_1px_var(--border)]';

// The secondary text step of the v2 parts: 12px at the default 14px body size (badges, chips, the action pill's count).
export const TEXT_SMALL = 'text-[calc(var(--suite-ui-font-size)*12/14)]';

// The keyboard focus of a v2 part that is itself a button (an interactive stat tile or list row).
export const FOCUS_RING = 'focus-visible:ring-ring/50 focus-visible:ring-3 focus-visible:outline-none';

// The secondary button's look on the ladder (soft grey surface-3), which CommonButton's `secondary` and every dialog's
// Cancel draw (UI-12 item 1: one look for backing out).
export const SECONDARY = 'bg-surface-3 text-text hover:bg-surface-3/80';

// The segmented look of the v2 parts (UI design pass §1b): a grey track whose chosen item is raised in white, the others
// in the second text step. CommonTabsList variant="segmented" with its triggers, CommonSegmented and the shell's right
// panel tabs draw it. Each part adds its own height and text size. `segment-chosen:` (styles.css) picks the chosen item
// whichever part draws it: an active tab, a checked radio or a selected tab button.
export const SEGMENTED_TRACK = 'gap-0.5 rounded-[12px] bg-neutral-soft p-[3px]';
export const SEGMENTED_ITEM =
  'rounded-[9px] px-3 text-text-2 hover:text-text segment-chosen:bg-background segment-chosen:text-text segment-chosen:shadow-[0_0_0_1px_var(--border),0_1px_2px_var(--line-faint)] dark:segment-chosen:bg-surface-3 dark:segment-chosen:text-text';

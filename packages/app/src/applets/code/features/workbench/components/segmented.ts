// The segmented look of the v2 parts (CommonTabsList variant="segmented"; UI design pass v2, board "ComRun") for the
// scratchpad's own segmented controls, "Changes to data" (a radio group) and the output's tabs, which keep their own
// keyboard handling: a grey track, the chosen segment raised in white.

/** The grey track around the segments. */
export const SEGMENT_TRACK = 'bg-neutral-soft gap-0.5 rounded-[12px] p-[3px]';
/** One segment. */
export const SEGMENT =
  'focus-visible:ring-ring inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[9px] px-3 text-[calc(var(--suite-ui-font-size)*13/14)] font-medium shadow-none outline-none focus-visible:ring-2';
/** The chosen segment and the others. */
export const SEGMENT_STATE = {
  chosen:
    'bg-background hover:bg-background text-text shadow-[0_0_0_1px_var(--border),0_1px_2px_var(--line-faint)] dark:bg-surface-3',
  idle: 'text-text-2 hover:text-text hover:bg-transparent',
} as const;

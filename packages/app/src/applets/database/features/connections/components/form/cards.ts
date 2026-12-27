// The connection form's cards (board NebAdd): engines, environments, sign-ins and tunnels are drawn alike. White (the
// card's own ground in dark, as CommonCard is drawn), a hairline edge, the chosen one with the accent ring in place of
// its edge; focus shows the app's ring; a card that can't be picked fades.
export const PICK_CARD =
  'bg-background border-line hover:border-line-strong rounded-[12px] border outline-none transition-colors ' +
  'focus-visible:ring-ring/50 focus-visible:ring-3 aria-checked:border-transparent aria-checked:ring-2 ' +
  'aria-checked:ring-accent-strong disabled:cursor-default disabled:opacity-60 dark:bg-card';

/** A section's label in the form: sentence case, as the fields' own labels are. */
export const SECTION_LABEL = 'text-text text-sm font-medium';

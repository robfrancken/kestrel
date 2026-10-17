// The CommonButtons in a toolbar, dialog or section, by variant, for the design language's "one primary action"
// tests. A primary button is found by its fill: `bg-primary` is the default variant's class alone, and it stays when
// the button names no variant (no data-variant) or sits in a tooltip trigger (whose data-slot replaces the button's).

/** Matches a primary (`default`-variant) CommonButton. */
export const PRIMARY_BUTTON = 'button.bg-primary, a.bg-primary';

/** The primary buttons inside `root`, in document order. */
export function primaryButtons(root: ParentNode | null | undefined): Element[] {
  return [...(root?.querySelectorAll(PRIMARY_BUTTON) ?? [])];
}

/** The variants of the confirming buttons inside `root` (primary or soft destructive), in document order. */
export function confirmingVariants(root: ParentNode | null | undefined): string[] {
  return [...(root?.querySelectorAll(`${PRIMARY_BUTTON}, [data-variant="destructive"]`) ?? [])].map((b) =>
    b.matches(PRIMARY_BUTTON) ? 'default' : 'destructive',
  );
}

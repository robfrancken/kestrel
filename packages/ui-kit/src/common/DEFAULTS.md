# Wrapper defaults

A `Common*` wrapper changes nothing by default (spec 03 §2.3), except for the app-wide defaults below, chosen for
{brand}'s dense desktop UI. `pnpm ui:wrap` applies them from `scripts/defaults.mjs`, and each family's generated
test checks them (`expectWrapperDefaults`). Pass the prop, or a class, to override a default.

| Wrapper                        | Default                                                                                                                                                                  | Why                                                                                                                                                                   |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CommonButton`                 | `size="sm"`                                                                                                                                                              | A control is 28 px tall in the compact density and 32 px in comfortable (spec 03 §3). shadcn-vue's default size is taller.                                            |
| `CommonInput`                  | class `h-8 border-line-strong bg-surface-1 dark:bg-surface-1`                                                                                                            | Inputs match the button height (shadcn-vue's input is `h-9`) and sit on `surface-1` with a `line-strong` outline (design language §2.2). A consumer's own class wins. |
| `CommonTextarea`               | class `border-line-strong bg-surface-1 dark:bg-surface-1`                                                                                                                | Fields sit on `surface-1` with a `line-strong` outline.                                                                                                               |
| `CommonNativeSelect`           | class `border-line-strong bg-surface-1 dark:bg-surface-1`                                                                                                                | Same field surface.                                                                                                                                                   |
| `CommonInputGroup`             | class `border-line-strong bg-surface-1 dark:bg-surface-1`                                                                                                                | Same field surface.                                                                                                                                                   |
| `CommonSelectTrigger`          | `size="sm"`, class `border-line-strong bg-surface-1 dark:bg-surface-1 dark:hover:bg-surface-3`                                                                           | Same control height and field surface; hover lifts to `surface-3`.                                                                                                    |
| `CommonToggle`                 | `size="sm"`                                                                                                                                                              | Same control height.                                                                                                                                                  |
| `CommonToggleGroup`            | `size="sm"`                                                                                                                                                              | Same control height.                                                                                                                                                  |
| `CommonSonner`                 | `position="bottom-right"`                                                                                                                                                | Toasts stay clear of the tab strip and the editor.                                                                                                                    |
| `CommonDropdownMenuContent`    | class `rounded-xl`                                                                                                                                                       | Menus take the card radius (7 px crisp, 16 px soft; design language §2.3); shadcn-vue's is the control radius.                                                        |
| `CommonDropdownMenuSubContent` | class `rounded-xl`                                                                                                                                                       | Same.                                                                                                                                                                 |
| `CommonContextMenuContent`     | class `rounded-xl`                                                                                                                                                       | Same.                                                                                                                                                                 |
| `CommonContextMenuSubContent`  | class `rounded-xl`                                                                                                                                                       | Same.                                                                                                                                                                 |
| `CommonMenubarContent`         | class `rounded-xl`                                                                                                                                                       | Same.                                                                                                                                                                 |
| `CommonMenubarSubContent`      | class `rounded-xl`                                                                                                                                                       | Same.                                                                                                                                                                 |
| `CommonPopoverContent`         | class `rounded-xl`                                                                                                                                                       | Same.                                                                                                                                                                 |
| `CommonHoverCardContent`       | class `rounded-xl`                                                                                                                                                       | Same.                                                                                                                                                                 |
| `CommonSelectContent`          | class `rounded-xl`                                                                                                                                                       | Same.                                                                                                                                                                 |
| `CommonKbd`                    | class `border border-line-strong bg-transparent font-mono text-caption text-text-2`                                                                                      | Keycaps are Geist Mono 11 px in a 1 px `line-strong` outlined cap (design language §3 item 8).                                                                        |
| `CommonTabsList`               | class `h-auto gap-1 rounded-none border-b bg-transparent p-0`                                                                                                            | Tabs sit on a hairline, not in a pill (§3 item 3).                                                                                                                    |
| `CommonTabsTrigger`            | class `rounded-none border-0 border-b-2 border-transparent bg-transparent text-text-2 shadow-none`, and the active tab `border-selection-bar text-text` (light and dark) | The active tab is underlined by the 2 px selection bar; the others are `text-2`.                                                                                      |
| `CommonSkeleton`               | class `bg-surface-3`                                                                                                                                                     | Placeholders sit on `surface-3`. They don't pulse: `styles.css` stops every skeleton's pulse (design language §2.4, §7 item 5).                                       |
| `CommonSpinner`                | class `text-text-3`                                                                                                                                                      | A quiet spinner; it keeps turning, except under reduced motion (§7 item 5).                                                                                           |

The customized `CommonButton` and `CommonBadge` (marked `// customized`) draw their variants on the ladder: outline,
secondary and ghost on `surface-3` and `line-strong`, and destructive as a soft danger fill (`src/lib/variants.ts`),
never white on red. Colours shadcn-vue hard-codes inside `src/ui` (the dialog, alert-dialog, sheet and drawer scrims,
the slider thumb) and @unovis's chart greys are mapped onto tokens in `styles.css`; `test/raw-colors.e2e.ts` checks
that nothing else draws a colour outside the theme.

## Density

`data-density="compact"` (the default) or `"comfortable"` on `<html>` switches Tailwind's `--spacing` unit in
`styles.css`, so every Tailwind size scales with it: `h-8` is 28 px in compact and 32 px in comfortable. Sidebar rows
use `--suite-sidebar-row-height` (8 steps: 28 px compact, 32 px comfortable) and grid rows `--suite-grid-row-height`
(`--suite-row-height`, 9 steps: 31 px compact, 36 px comfortable; design-language design §2.4).

## Render-function wrappers

These wrappers are typed render-function components (spec 03 §2.3) instead of SFCs, because shadcn-vue re-exports a
library component rather than an SFC whose types could be copied:

| Wrapper                    | Wraps                               |
| -------------------------- | ----------------------------------- |
| `CommonChartCrosshair`     | `VisCrosshair` from `@unovis/vue`   |
| `CommonChartTooltip`       | `VisTooltip` from `@unovis/vue`     |
| `CommonComboboxCancel`     | `ComboboxCancel` from `reka-ui`     |
| `CommonDropdownMenuPortal` | `DropdownMenuPortal` from `reka-ui` |
| `CommonForm`               | `Form` from `vee-validate`          |
| `CommonFormField`          | `Field` from `vee-validate`         |
| `CommonFormFieldArray`     | `FieldArray` from `vee-validate`    |

# Wrapper defaults

A `Common*` wrapper changes nothing by default (spec 03 §2.3), except for the app-wide defaults below, chosen for
{brand}'s dense desktop UI. `pnpm ui:wrap` applies them from `scripts/defaults.mjs`, and each family's generated
test checks them (`expectWrapperDefaults`). Pass the prop, or a class, to override a default.

| Wrapper               | Default                   | Why                                                                                                                        |
| --------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `CommonButton`        | `size="sm"`               | A control is 28 px tall in the compact density and 32 px in comfortable (spec 03 §3). shadcn-vue's default size is taller. |
| `CommonInput`         | class `h-8`               | Inputs match the button height; shadcn-vue's input is `h-9`. A consumer's own height class wins.                           |
| `CommonSelectTrigger` | `size="sm"`               | Same control height.                                                                                                       |
| `CommonToggle`        | `size="sm"`               | Same control height.                                                                                                       |
| `CommonToggleGroup`   | `size="sm"`               | Same control height.                                                                                                       |
| `CommonSonner`        | `position="bottom-right"` | Toasts stay clear of the tab strip and the editor.                                                                         |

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

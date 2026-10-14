# @suite/ui-kit

Kestrel's UI components and theme: every shadcn-vue component, used only through typed `Common*` wrappers
(spec 03 §2), plus the design tokens (spec 03 §3).

## Public API

| Import                     | What you get                                                                                                                                                                                                  |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@suite/ui-kit`            | Every `Common*` wrapper (`CommonButton`, `CommonDialogContent`…), prefixed helpers (`commonButtonVariants`, `useCommonSidebar`), prefixed types (`CommonButtonVariants`), and `cn()`                          |
| `@suite/ui-kit/styles.css` | Tailwind v4 with every token: shadcn colors, environment colors, grid and editor tokens, typography, density                                                                                                  |
| `@suite/ui-kit/gallery`    | `UiGallery`, which renders a demo of every component family                                                                                                                                                   |
| `@suite/ui-kit/themes`     | The thirteen built-in themes, `ladderTheme`, `resolveTheme`, `validateTheme`, colour and contrast maths, and `applyThemeToElement`. No Vue and no DOM at load, so the core can import it (theming design §10) |

Never import `@suite/ui-kit/ui/...` or anything under `src/ui`: the `suite/boundaries` lint rule and
`pnpm ui:check` both reject it.

- **Wrappers forward everything.** Props, events, slots (including scoped slots), attrs such as `class` and
  `data-testid`, and exposed methods reach the shadcn-vue part. The only changes are the defaults in
  [`src/common/DEFAULTS.md`](src/common/DEFAULTS.md).
- **Theme.** Put `.dark` on `<html>` for the dark theme. Set `data-density="comfortable"` on `<html>` for larger
  controls (compact is the default). Set `--suite-ui-font-size` from the `appearance.uiFontSize` setting, and
  `--accent-window` to the connection or environment color.
- **Icons.** shadcn-vue parts use `@lucide/vue`; use it in new code too.
- **The colour ladder** (design-language design §2.2). Every theme is written on sixteen rungs with `ladderTheme()`
  (`src/themes/ladder.ts`), which fills shadcn's tokens from them. Each rung is a Tailwind colour:

  | Rung                                  | Token (`THEME_LADDER`)                             | Classes                                      |
  | ------------------------------------- | -------------------------------------------------- | -------------------------------------------- |
  | `frame`                               | `--sidebar`                                        | `bg-frame`: window, rail, sidebars           |
  | `surface-1`                           | `--card`                                           | `bg-surface-1`: cards, inputs, menus         |
  | `surface-2`                           | `--background`                                     | `bg-surface-2`: the main inset panel         |
  | `surface-3`                           | `--accent`                                         | `bg-surface-3`: hover, selected tree row     |
  | `line` / `line-strong` / `line-faint` | `--border` / `--input` / `--line-faint`            | `border-line`, `border-line-strong`, …       |
  | `text` / `text-2` / `text-3`          | `--foreground` / `--muted-foreground` / `--text-3` | `text-text`, `text-text-2`, `text-text-3`    |
  | `accent`                              | `--accent-strong`                                  | `text-accent-strong`, `bg-accent-strong`     |
  | `accent-soft` / `accent-ring`         | `--accent-soft` / `--accent-ring`                  | `bg-accent-soft`, `ring-accent-ring`         |
  | `primary` / `primary-foreground`      | `--primary` / `--primary-foreground`               | `bg-primary text-primary-foreground`         |
  | `selection-bar`                       | `--selection-bar`                                  | `border-selection-bar`: the selected row/tab |

  The spec's `accent` rung is `accent-strong`: `bg-accent` stays shadcn's hover surface (`surface-3`). Status pills
  use `success` / `warning` / `neutral` / `danger` with their `-soft` fills; environment cues use `env-<tag>`,
  `-soft`, `-border` and `-text`.

- **Linting `.vue` imports.** A package that imports wrappers from `.ts` files needs a `*.vue` module declaration for
  typescript-eslint, like [`src/vue-shims.d.ts`](src/vue-shims.d.ts).

## Commands

| Command                                | What it does                                                                                                                                                                                                                 |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm ui:add <component…>`             | Runs the pinned shadcn-vue CLI (`scripts/ui-add.mjs`), fits its `#ui-kit/` imports to the import rule (relative up to a sibling folder), formats the files, then generates wrappers. Add `--overwrite` to update components. |
| `pnpm ui:wrap`                         | Regenerates wrappers, family tests and index files from `src/ui`                                                                                                                                                             |
| `pnpm ui:check`                        | Fails if a part has no wrapper, or if anything outside `src/common` imports `src/ui` (runs in CI)                                                                                                                            |
| `pnpm --filter @suite/ui-kit dev`      | The gallery in a browser, with a theme select (`?theme=<id>`) and density switches                                                                                                                                           |
| `pnpm --filter @suite/ui-kit test:web` | The gallery in Chromium in every built-in theme; fails on console errors and saves screenshots                                                                                                                               |

The root `ui:*` scripts call the package scripts.

## Customizing a wrapper

Generated wrappers start with a header comment. To change one by hand, add a line `// customized` right below the
header: `pnpm ui:wrap` then never overwrites it. Prefer an entry in `scripts/defaults.mjs` (and a row in
`DEFAULTS.md`) for a simple default. Never edit `src/ui`; see [`PATCHES.md`](PATCHES.md).

## Layout

- `src/ui/`: the shadcn-vue CLI's output (generated).
- `src/common/`: the wrappers, one folder per component family, each with a generated smoke test (generated).
- `src/gallery/`: `UiGallery` and one demo per family in `demos/`.
- `src/styles.css`: the tokens, with Graphite Light in `:root` and Graphite in `.dark`; `src/fonts.css`: Geist and
  Geist Mono. `src/lib/utils.ts`: `cn()`.
- `src/themes/`: one file per built-in theme, the validator and the colour maths (`@suite/ui-kit/themes`).
- `scripts/`: `ui:add`, `ui:wrap`, `ui:check` and their tests.
- `test/`: the wrapper test helper, contrast, theme-CSS, lint-fixture and defaults checks, the type test, the gallery test.
- `dev/`: the gallery dev page.

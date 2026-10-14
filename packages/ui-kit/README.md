# @suite/ui-kit

{brand}'s UI components and theme: every shadcn-vue component, used only through typed `Common*` wrappers
(spec 03 §2), plus the design tokens (spec 03 §3).

## Public API

| Import                     | What you get                                                                                                                                                                                |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@suite/ui-kit`            | Every `Common*` wrapper (`CommonButton`, `CommonDialogContent`…), prefixed helpers (`commonButtonVariants`, `useCommonSidebar`), prefixed types (`CommonButtonVariants`), and `cn()`        |
| `@suite/ui-kit/styles.css` | Tailwind v4 with every token: shadcn colors, environment colors, grid and editor tokens, typography, density                                                                                |
| `@suite/ui-kit/gallery`    | `UiGallery`, which renders a demo of every component family                                                                                                                                 |
| `@suite/ui-kit/themes`     | The eight built-in themes, `resolveTheme`, `validateTheme`, colour and contrast maths, and `applyThemeToElement`. No Vue and no DOM at load, so the core can import it (theming design §10) |

Never import `@suite/ui-kit/ui/...` or anything under `src/ui`: the `suite/boundaries` lint rule and
`pnpm ui:check` both reject it.

- **Wrappers forward everything.** Props, events, slots (including scoped slots), attrs such as `class` and
  `data-testid`, and exposed methods reach the shadcn-vue part. The only changes are the defaults in
  [`src/common/DEFAULTS.md`](src/common/DEFAULTS.md).
- **Theme.** Put `.dark` on `<html>` for the dark theme. Set `data-density="comfortable"` on `<html>` for larger
  controls (compact is the default). Set `--suite-ui-font-size` from the `appearance.uiFontSize` setting, and
  `--accent-window` to the connection or environment color.
- **Icons.** shadcn-vue parts use `@lucide/vue`; use it in new code too.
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
- `src/styles.css`: the tokens, with Light in `:root` and Dark in `.dark`. `src/lib/utils.ts`: `cn()`.
- `src/themes/`: one file per built-in theme, the validator and the colour maths (`@suite/ui-kit/themes`).
- `scripts/`: `ui:add`, `ui:wrap`, `ui:check` and their tests.
- `test/`: the wrapper test helper, contrast, theme-CSS, lint-fixture and defaults checks, the type test, the gallery test.
- `dev/`: the gallery dev page.

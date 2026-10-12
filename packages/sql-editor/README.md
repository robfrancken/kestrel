# @suite/sql-editor

{brand}'s SQL editor: `<SqlEditor>`, a CodeMirror 6 component (spec 02 §9.5, WP 1.10). It provides dialect
highlighting, schema- and alias-aware autocomplete, highlighting of the statement at the cursor, run events with
exact offsets, error markers, multiple cursors, find and replace, and themes from ui-kit's editor tokens.

## Public API

```ts
import { SqlEditor, type RunEvent, type SqlEditorApi } from '@suite/sql-editor';
```

`SqlEditor` is an async component: CodeMirror loads with the first editor, not in the initial bundle
(spec 03 §12; `src/__tests__/bundle.test.ts` checks it).

| Prop              | Type                      | Notes                                                                      |
| ----------------- | ------------------------- | -------------------------------------------------------------------------- |
| `modelValue`      | `string`                  | `v-model`. Setting it from outside keeps the undo history.                 |
| `dialect`         | `SqlDialect`              | `postgres`, `mysql`, `mariadb`, `sqlite`, `generic`                        |
| `settings`        | `EditorSettings`          | Font, size, tab size, line numbers, word wrap, autocomplete                |
| `schemaProvider`  | `SchemaProvider`          | `load()` is cached by the caller; `columns()` is called on demand          |
| `readOnly`        | `boolean`                 | Running still works                                                        |
| `errorMarkers`    | `{ from; to; message }[]` | Underline, gutter marker and hover message                                 |
| `keymap`          | `Record<string, string>`  | Command id → key (`'Mod+Shift+Enter'`); replaces the default; `''` unbinds |
| `noStatementHint` | `string`                  | Inline hint when Mod+Enter finds no statement (pass the localized text)    |
| `phrases`         | `Record<string, string>`  | CodeMirror's own texts (search panel…), for localization                   |

Events: `update:modelValue`, `run` (`{ mode: 'statement' | 'selection' | 'all', sql, sqlOffset }`),
`cursor-change` (`{ offset, selection }`) and `format`. Exposed methods (`SqlEditorApi`): `focus()`,
`setCursor(offset)`, `revealRange(from, to)`, `format()`, `formatWith(fn)`, `insertText(text)` and `exec(commandId)` (runs one of the editor's own commands by its `keymap` id, e.g. `editor.find`, so the host can offer it in a palette).

- **Offsets** are UTF-16 document positions, which is what CodeMirror and `@suite/sql-tools` use.
- **Run.** `sqlOffset` is where `sql` starts in the document. The statement at the cursor follows
  `statementAt`'s rules. The core re-splits what it runs (WP 1.6).
- **Format.** Shift+Alt+F and `format()` emit `format`. The owner calls `formatSql` and sets the value, or uses
  `formatWith(fn)`; both are one undoable step.
- **Large documents.** On documents over 1 MB, `update:modelValue` is emitted at most every 100 ms, so typing
  doesn't turn megabytes into a string on every key. It is always emitted before `run` and `format`, on blur and
  on unmount.

### Keymap command ids

| Id                         | macOS | Windows / Linux      |
| -------------------------- | ----- | -------------------- |
| `query.run`                | ⌘↩    | Ctrl+Enter           |
| `query.runAll`             | ⇧⌘↩   | Ctrl+Shift+Enter     |
| `query.format`             | ⌥⇧F   | Shift+Alt+F          |
| `editor.toggleComment`     | ⌘/    | Ctrl+/               |
| `editor.find`              | ⌘F    | Ctrl+F               |
| `editor.replace`           | ⌥⌘F   | Ctrl+H               |
| `editor.addNextOccurrence` | ⌘D    | Ctrl+D               |
| `editor.undo`              | ⌘Z    | Ctrl+Z               |
| `editor.redo`              | ⇧⌘Z   | Ctrl+Y, Ctrl+Shift+Z |

Alt-click adds a cursor. An overridden key no longer runs anything: neither its old action nor a CodeMirror default.

## Commands

| Command                                     | What it does                                                                                    |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `pnpm --filter @suite/sql-editor dev`       | The demo harness: fake schema provider, dialect switcher, 5 MB loader, themes (`?theme=dark`)   |
| `pnpm vitest run --project sql-editor`      | Component and unit tests (happy-dom)                                                            |
| `pnpm --filter @suite/sql-editor test:web`  | The demo in Chromium: run events, completion, error markers, benchmarks, light/dark screenshots |
| `pnpm --filter @suite/sql-editor typecheck` | vue-tsc                                                                                         |

The browser tests write screenshots and `benchmarks.json` (5 MB open time, typing latency) to
`test-results/sql-editor/`.

## Layout

| Path                          | What                                                                                 |
| ----------------------------- | ------------------------------------------------------------------------------------ |
| `src/SqlEditorImpl.vue`       | The component: props → compartments, value sync, exposed API                         |
| `src/cm/statement-index.ts`   | The document's statements, re-split only near each edit; first build in 12 ms slices |
| `src/cm/current-statement.ts` | The highlighted statement (debounced) and `statementAtOffset`                        |
| `src/cm/run.ts`               | Run commands and the "no statement" hint                                             |
| `src/cm/completion/`          | Completion source, alias resolution, quoting, ranking, dialect keywords              |
| `src/cm/keymap.ts`            | Default keys (03 §7.2) and overrides                                                 |
| `src/cm/theme.ts`             | Theme and syntax colours from ui-kit tokens                                          |
| `dev/`                        | The demo harness and its fake schema                                                 |

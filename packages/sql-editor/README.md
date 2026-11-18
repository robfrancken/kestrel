# @suite/sql-editor

Kestrel's SQL editor: `<SqlEditor>`, a CodeMirror 6 component (spec 02 §9.5, WP 1.10). It provides dialect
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
| `keyBindings`     | `'default' \| 'vim'`      | `'vim'` turns on Vim mode (below); default `'default'`                     |
| `reservedKeys`    | `string[]`                | Vim mode: key specs (`'Ctrl+W'`, `'Mod+T'`) that always reach the app      |
| `snippets`        | `EditorSnippet[]`         | Snippets offered in completion by prefix (WP 5.13, below); default `[]`    |

Events: `update:modelValue`, `run` (`{ mode: 'statement' | 'selection' | 'all', sql, sqlOffset }`),
`cursor-change` (`{ offset, selection }`), `format` and `ex-command` (`{ name: 'write' | 'quit' | 'writeQuit' }`).
Exposed methods (`SqlEditorApi`): `focus()`, `setCursor(offset)`, `revealRange(from, to)`, `format()`, `formatWith(fn)`, `insertText(text)`, `insertSnippet(body)` (WP 5.13) and `exec(commandId)` (runs one of the editor's own commands by its `keymap` id, e.g. `editor.find`, so the host can offer it in a palette).

- **Offsets** are UTF-16 document positions, which is what CodeMirror and `@suite/sql-tools` use.
- **Snippets** (WP 5.13, `src/cm/snippets.ts`). `EditorSnippet` is `{ prefix, name, body, description? }`. Typing a word that starts a snippet's `prefix` (ignoring case, hyphens included) offers it beside the SQL completions, labelled by its prefix with its name and description; Ctrl+Space with nothing typed offers them all. Nothing is offered in a string or a comment, by the SQL source's own rule (`completionTargetAt`), and nothing while `settings.autocomplete` is off. `body` is CodeMirror snippet text: `${1:text}` and `${name}` are tab stops (equal names are linked), `#{…}` too, and `\{` / `\}` are literal braces, so a `${name}` query parameter is written `$\{name\}`. Accepting it, or `insertSnippet(body)`, inserts it over the selection in one undoable step and selects the first stop; Tab and Shift+Tab move between stops, and reaching the last stop, or Escape, ends the snippet.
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

### Vim mode (WP 10.3)

`keyBindings: 'vim'` loads [`@replit/codemirror-vim`](https://github.com/replit/codemirror-vim) the first time an
editor asks for it (its own chunk, never in the entry or editor chunk: `bundle.test.ts`), and `'default'` takes it
off again, keeping the text, the cursor and the undo history. Only the host decides which editors get it (the query
tab; never read-only viewers or dialogs, where Escape and Enter belong to the dialog).

- **Keys, in this order** (`src/cm/vim.ts`): `reservedKeys`, and Ctrl+C, Ctrl+X and Ctrl+V off macOS, pass through
  the editor untouched (no `preventDefault`), so the app's shortcut or the browser's copy, cut and paste happens.
  Then run, run all and format (with the `keymap` overrides) and the tab-focus toggle (Ctrl+M, ⇧⌥M on macOS) work in
  every mode. Vim gets every other key, the editor's own included (Ctrl+D scrolls, Ctrl+F pages). Ctrl+Q (and
  Ctrl+V on macOS) starts visual block.
- **Ex commands:** `:w`, `:q`, `:wq` and `:x` emit `ex-command` (`write`, `quit`, `writeQuit`, `writeQuit`); the
  host saves and closes. The other ex commands are the extension's own; it has no `:!`, `:read` or `:edit`, so
  nothing runs a program or reads a file.
- **Registers:** `"+` and `"*` are the system clipboard (`navigator.clipboard`): written on yank, read on put. The
  unnamed register stays in the editor.
- **Status line:** the mode and pending keys in Vim notation (`--INSERT--`, `"a2d`), in the editor's colours, with
  `role="status"` and `aria-live="polite"` (`data-testid="sql-editor.vimStatus"`).

### `<SqlDiffView>` (WP 5.12)

```ts
import { SqlDiffView, type SqlDiffViewProps } from '@suite/sql-editor';
```

Two read-only SQL texts side by side ([`@codemirror/merge`](https://github.com/codemirror/merge)), lines aligned,
long unchanged runs collapsed ("20 unchanged lines"; a click opens one). The schema diff tab shows an object's DDL
in it, source left, target right. Like `SqlEditor`, it is an async component, and the merge package loads with the
first diff view, never with the editor (`bundle.test.ts`).

| Prop                      | Type                     | Notes                                                              |
| ------------------------- | ------------------------ | ------------------------------------------------------------------ |
| `left`, `right`           | `string`                 | The two texts. A change builds the view anew                       |
| `dialect`                 | `SqlDialect`             | Highlighting                                                       |
| `settings`                | `EditorSettings`         | Font, size, tab size, line numbers, word wrap; autocomplete is off |
| `leftLabel`, `rightLabel` | `string`                 | Each side's accessible name (localized by the host)                |
| `phrases`                 | `Record<string, string>` | CodeMirror's texts (`'$ unchanged lines'`), for localization       |

Both sides mark differences the same way, in theme tokens (`src/diff/theme.ts`): the changed lines get
`--warning-soft`, the changed text a `--warning` underline, and the gutter a `--warning` bar. Red and green would
say one side is newer, which a comparison doesn't. The view scrolls in its own box (`data-testid="sql-diff-view"`),
which takes focus so the keyboard can scroll it.

## Commands

| Command                                     | What it does                                                                                                             |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `pnpm --filter @suite/sql-editor dev`       | The demo harness: fake schema provider, dialect switcher, 5 MB loader, themes (`?theme=dark`), the diff view (`?diff=1`) |
| `pnpm vitest run --project sql-editor`      | Component and unit tests (happy-dom)                                                                                     |
| `pnpm --filter @suite/sql-editor test:web`  | The demo in Chromium: run events, completion, error markers, benchmarks, light/dark screenshots                          |
| `pnpm --filter @suite/sql-editor typecheck` | vue-tsc                                                                                                                  |

The browser tests write screenshots and `benchmarks.json` (5 MB open time, typing latency) to
`test-results/sql-editor/`.

## Layout

| Path                          | What                                                                                                                          |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `src/SqlEditorImpl.vue`       | The component: props → compartments, value sync, exposed API                                                                  |
| `src/cm/statement-index.ts`   | The document's statements, re-split only near each edit; first build in 12 ms slices                                          |
| `src/cm/current-statement.ts` | The highlighted statement (debounced) and `statementAtOffset`                                                                 |
| `src/cm/run.ts`               | Run commands and the "no statement" hint                                                                                      |
| `src/cm/completion/`          | Completion source, cursor clause and target, ranking, dialect keywords (sources, aliases and quoting are `@suite/sql-tools`') |
| `src/cm/keymap.ts`            | Default keys (03 §7.2) and overrides                                                                                          |
| `src/cm/vim.ts`               | Vim mode: the on-demand load, key routing, ex commands, clipboard register, status                                            |
| `src/cm/theme.ts`             | Theme and syntax colours from ui-kit tokens                                                                                   |
| `src/diff/`                   | `<SqlDiffView>` and its difference marks                                                                                      |
| `dev/`                        | The demo harness and its fake schema                                                                                          |

# safety

Safe-mode UX and environment cues for the database applet (WP 2.6: SAFE-1 UI, SAFE-2, SAFE-4). The gate itself lives in the core (spec 01 §4.5); this feature makes its decisions visible.

| Piece                                                  | Where                                                               |
| ------------------------------------------------------ | ------------------------------------------------------------------- |
| Rich `executionConfirm` (replaces the shell's default) | `components/ConfirmDialog.vue`, `components/StatementList.vue`      |
| Lowering safe mode on production                       | `components/LowerLevelDialog.vue`, `composables/safety.ts`          |
| Safe-mode status item and "How safe mode works"        | `components/SafeModeStatus.vue`, `components/SafeModeHelp.vue`      |
| Environment badge                                      | `components/EnvironmentStatus.vue`                                  |
| Window title suffix                                    | `composables/window-title.ts`                                       |
| "Safety" settings section                              | `components/SafetySettings.vue`                                     |
| WCAG contrast maths                                    | `composables/contrast.ts` (checked by `__tests__/contrast.test.ts`) |

## For other features

- Ask before running SQL with `ctx.services.get('executionConfirm').confirm({ ...confirmationRequired, origin })`, with the `ConfirmationRequired` the core returned. It resolves `true` only when the user confirmed; then re-run with the token. Pass `note` (one translated sentence) to say something the statements can't, such as "EXPLAIN ANALYZE runs the statement"; it shows under the origin line, as text. Pass `action` (translated) when the origin's button wording isn't specific enough, such as "End session".
- Read the level from the `safety.level` context key (`readOnly` → disable editing, show a banner). Never import this feature.
- `safety.setDefaultLevel` with `{ environment, level }` saves an environment's default (the Settings section uses it).
- `safety.changeLevel` with `{ level, connectionId? }` changes a connection's level (`'default'` = the environment default); without a level it opens the status item's menu.

## Behaviour

- **The dialog** names the connection and environment ("Run 3 statements on prod-eu (production)?"), lists each statement with highlighting, a kind chip and destructive reasons in plain words, and words the heading and button for the origin (editor, grid, structure, import, SQL file, restore, admin), with the caller's note under the origin line. A kill's confirmation (WP 5.10) names the session it stops: its id, user, database and statement, as text with bidi and control characters shown as escapes (`composables/controls.ts`). Default focus is Cancel. With `requireTypedName` the confirm button stays disabled, and Enter does nothing, until the connection name is typed exactly.
- **Lowering safe mode** on a production connection asks first; turning it off needs the typed name (while `safety.typedConfirmationForProduction` is on).
- **Environment badge:** filled with the environment colour (or the connection colour, with black or white text, whichever contrasts more); on production always red and reading "PRODUCTION".
- **Window title:** `<connection> — {brand} {applet.database}`, plus ` — production` and ` (read-only)`; `{brand} {applet.database}` without a connection.
- **Settings:** `safety.defaultLevels` per environment and `safety.typedConfirmationForProduction`; open connections on "default" pick up a change at once. Lowering the production default asks first, and turning it off needs "production" typed.

The dialogs run in a small Vue app the feature mounts on `<body>` (features have no overlay contribution point); they get the feature context through `composables/context.ts`.

## Tests

```bash
pnpm vitest run --project app src/applets/database/features/safety   # unit and component tests
pnpm --filter @suite/app test:web                                     # browser flows: test/browser/safety.spec.ts
```

The browser flows save screenshots of the production, staging and local cues in both themes, and of the production dialog, to `test-results/`.

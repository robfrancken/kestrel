# settings

Settings, keymap and themes (WP 2.7, APP-3, APP-4, APP-7, APP-8): a suite-wide feature, active in every applet.

| Command                    | Shortcut    | What it does                                                                |
| -------------------------- | ----------- | --------------------------------------------------------------------------- |
| `settings.open`            | ⌘, / Ctrl+, | Opens settings; `{ section?: string }` opens at a section id                |
| `settings.copyDiagnostics` | —           | Copies `app.diagnostics` (palette, Help menu, the Privacy section's button) |

## The settings window

A large dialog, not a tab: shell tabs belong to a connection, and settings must open without one. The shell has no
place where a suite-wide feature can put a dialog while no connection is open, so `composables/host.ts` renders
`SettingsHost.vue` next to the app on first use, with the app's own context (i18n, Pinia, shell). A shell overlay hook
would replace that file.

The left side lists every feature's `settingsSections` (sorted by `order`), a search box that filters settings by
label and key across sections, and export and import.

## Contributing a section

```ts
settingsSections: [
  { id: 'safety', title: 'safety.settings.title', order: 80, keys: ['safety.defaultLevels'] },
];
```

- **`keys` only:** the settings feature renders a control for each key from the contracts' zod schema
  (`composables/schema.ts`): boolean → switch, enum → select, number → number input with its range, string → input,
  string record → key/value editor, object of those → one control per field (a select per environment for
  `safety.defaultLevels`). Each row has its label, description, "Reset to default", and an inline error when the core
  rejects a value. A refusal whose `data.reason` has text at `settings.setting.<key>.error.<reason>` (in the feature's
  locale that owns the key) shows that text, as `sites.dnsPort` does while .test names is on.
- **`component`:** the component renders the section; `keys`, if given, say which settings it edits (search and the
  coverage test use them). Mark the element that edits a key with `data-setting-key="<key>"`, or render
  `controls/SettingRow.vue`'s pattern yourself.
- Labels and descriptions of every key in the schema live here, under `settings.setting.<key>.label` and
  `.description`; option labels under `settings.option.<value>`; object field names under `settings.field.<name>`.

## Sections owned here

General, Appearance (the `appearance.*` settings, the theme and shape cards and the custom-theme actions), Editor, Data grid, Connections, History (with "Clear all history"), Keyboard shortcuts, Privacy and
diagnostics. The update settings (`updates.*`) are stored in General; WP 3.4 acts on them.

`__tests__/coverage.test.ts` mounts the app with every discovered feature and checks that each schema key is rendered
by some section. Keys whose section hasn't merged yet are allowed gaps: `safety.*` (WP 2.6), `transfer.toolPaths`
(WP 2.5). Remove a gap once its section lands.

## Keymap editor

Every registered command with its category, binding and source (default or custom); search by command or shortcut;
"Change" records a combination, stored as `{ key: 'Mod+Alt+K' }` (the platform's primary modifier written as `Mod`,
so one override works everywhere and is the text `SqlEditor`'s `keymap` prop takes); unbind (`null`), reset one,
reset all. A combination already in use shows a warning with "Use it for …" (reassign: the others are unbound);
existing conflicts from `keymap.conflicts()` show on each row with "Keep it for …". Everything is stored in
`keymap.overrides`, which the shell keymap, the palette hints and the native menu accelerators read.

## Export and import

Export downloads `{ format: 'suite.settings', version: 1, settings }` (settings hold no secrets; under Electron the
save dialog asks where). Import reads a chosen JSON file, rejects it with an explanation when it isn't JSON, isn't a
settings file, has another version, an unknown key or an invalid value, and changes nothing in that case; otherwise it
previews every value that differs, old and new, down to the field, with the safety settings (`safety.*`,
`protection.*`) flagged and listed first, and applies them through `settings.set` only on Apply. No core method reads
or writes an arbitrary file, so both go through the browser's download and file input.

## Privacy and diagnostics

The plain statement of what {brand} sends, the log level, the logs folder (`<dataDir>/logs` from `app.info`, opened
with the platform under Electron), "Copy diagnostics" (`app.diagnostics`, redacted by the core) and the secret-storage
backend from `app.info`, with a warning when it is weak (Linux without a keyring) or unavailable.

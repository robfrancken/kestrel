# settings

Settings, keymap and themes (WP 2.7, APP-3, APP-4, APP-7, APP-8): a suite-wide feature, active in every applet.

| Command                    | Shortcut    | What it does                                                                |
| -------------------------- | ----------- | --------------------------------------------------------------------------- |
| `settings.open`            | ⌘, / Ctrl+, | Opens settings; `{ section?: string }` opens at a section id (or page id)   |
| `settings.copyDiagnostics` | —           | Copies `app.diagnostics` (palette, Help menu, the Privacy section's button) |

## The settings page

Settings is a page (UI design pass §2). Until the shell can show pages (UI-1), `composables/host.ts` renders
`SettingsHost.vue` next to the app on first use, with the app's own context (i18n, Pinia, shell): a dialog as large as
the window.

The left side is the index of pages under "Find a setting", which filters settings by label and key across every page,
and export and import at the bottom. `composables/pages.ts` builds the pages from every feature's `settingsSections`:

- A suite-wide section names its `group` (`you`, `safety`, `projects`, `ai`) and is a page of its own there, its pages
  sorted by `order`.
- Every section of an applet makes one page for that applet under Tools, its sections in `order` under an "On this
  page" line of anchors. The registry knows an applet's sections from the feature's folder
  (`registry.appletOf.settingsSection`); a suite-wide feature's section about one applet names it with `applet` (the
  Data grid, Connections and History are {applet.database}'s).
- Page entries are `settings.sections.<page id>` (a section's id, or the applet's), with the ids of the sections they
  hold in `data-sections`; each section is `settings.section.<id>`. `settings.open { section }` takes either id: a
  section on a shared page is scrolled to and highlighted for a moment.

## Contributing a section

```ts
settingsSections: [
  {
    id: 'privacy',
    title: 'settings.section.privacy',
    order: 70,
    group: 'safety',
    keys: ['privacy.logLevel'],
  },
];
```

- **`group` or `applet`:** where the section is listed, as above. A section of an applet's own feature needs neither.
- **`more`:** of `keys`, the rarely changed ones; they fold under "More: …", which names them (`CommonMoreFold`). A
  search shows matching keys unfolded.
- **`headings`:** small grey headings over the page's groups of rows (UI-13), each keyed by the first key of its group:
  `{ 'updates.autoCheck': 'settings.heading.updates' }`. A search leaves them out. A custom component that renders
  its own rows gets them from `composables/headings.ts` and draws them with `GroupHeading.vue`.
- **`actions`:** a component for the page header's right side (UI-13): a list page's one main button ("Add an
  account"), or a ··· menu (Keyboard shortcuts' Reset all). It is read from the page's first section.
- **`keys` only:** the settings feature renders a control for each key from the contracts' zod schema
  (`composables/schema.ts`): boolean → switch, enum → select, number → number input with its range, string → input,
  string record → key/value editor, object of those → one control per field (a select per environment for
  `safety.defaultLevels`). Each row has its label, description, "Reset to default", and an inline error when the core
  rejects a value. A refusal whose `data.reason` has text at `settings.setting.<key>.error.<reason>` (in the feature's
  locale that owns the key) shows that text, as `sites.dnsPort` does while .test names is on.
- **`component`:** the component renders the section; `keys`, if given, say which settings it edits (search and the
  coverage test use them). Mark the element that edits a key with `data-setting-key="<key>"`, or render
  `controls/SettingRow.vue`'s pattern yourself. Every row is a `CommonSettingRow`: label, one sentence of help, the
  control on the right (under the label with `stacked`), and errors or warnings in its `message` slot.
- Labels and descriptions of every key in the schema live here, under `settings.setting.<key>.label` and
  `.description`; option labels under `settings.option.<value>`; object field names under `settings.field.<name>`.
- A description is one sentence of at most about 15 words saying what the setting does (`__tests__/copy.test.ts`
  holds it to 16). Edge cases, platform notes, ranges and examples go in `settings.setting.<key>.details`, which the
  row opens under the help from a "Details" toggle at the end of the label's line.

## Sections owned here

General, Appearance (the `appearance.*` settings, the theme and shape cards and the custom-theme actions), Editor, Data grid, Connections, History (with "Clear all history"), Keyboard shortcuts, Privacy and
diagnostics. The update settings (`updates.*`) are stored in General; WP 3.4 acts on them.

`__tests__/coverage.test.ts` mounts the app with every discovered feature and checks that each schema key is rendered
by some section. Keys whose section hasn't merged yet are allowed gaps: `safety.*` (WP 2.6), `transfer.toolPaths`
(WP 2.5). Remove a gap once its section lands.

## Keymap editor

Every registered command under a small heading for its category (board SetShortcuts), with its binding and "Custom"
when the user changed it; search by command or shortcut. A click on the shortcut records a combination ("Press the new
keys…", with Cancel), stored as `{ key: 'Mod+Alt+K' }` (the platform's primary modifier written as `Mod`, so one
override works everywhere and is the text `SqlEditor`'s `keymap` prop takes). A row's ··· menu removes the shortcut
(`null`) or resets it; Reset all is in the page header's ··· menu. A combination already in use is one amber sentence
under the row, and pressing it again moves it there (the others are unbound); existing conflicts from
`keymap.conflicts()` show on each row with "Keep it for …". Everything is stored in `keymap.overrides`, which the shell
keymap, the palette hints and the native menu accelerators read.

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

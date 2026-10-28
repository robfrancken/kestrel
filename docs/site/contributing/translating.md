# Translating

{brand}'s interface is written in English, and the community translates it on [Weblate](https://weblate.org/), an open-source translation platform. You don't need to write code or install anything: Weblate shows each English string beside a box for your language, checks what you type, and sends the result to the repository as a pull request.

## Joining

::: info Not open yet
The {brand} project on Hosted Weblate is being set up. Translations open once it exists, and this page will then link to it.
:::

The first languages to open are German, Spanish, French, Japanese, Brazilian Portuguese and Simplified Chinese.

**To ask for another language,** open a [feature request](https://github.com/robfrancken/kestrel/issues/new?template=feature_request.yml) with a title such as `Translation: Polish`, and say whether you'd like to translate it, review it, or both. The maintainer opens new languages in Weblate; translators can't add one themselves. Right-to-left languages, such as Arabic, Hebrew and Persian, can be opened for translation, but none ships until the interface mirrors properly from right to left.

Translations are contributions like code: they're published under {brand}'s [MIT licence](https://github.com/robfrancken/kestrel/blob/main/LICENSE).

## How a translation reaches the app

- Every feature keeps its English text in `locales/en.json`. Your language's file sits beside it as `locales/<lang>.json`, named with a BCP 47 tag and a hyphen: `de.json`, `pt-BR.json`, `zh-Hans.json`.
- Weblate commits your work under your name and keeps one pull request per language open against the `dev` branch.
- The maintainer runs `pnpm locales:check` and `pnpm brand:check` on it, then merges it. A translation that breaks a rule is fixed in Weblate, never in the repository, or Weblate's next push would undo the fix.
- Only `en.json` files are edited by hand. Every other locale file comes from Weblate.
- Translations ship inside the app. The app never downloads a translation and never contacts Weblate.

## What to keep exactly

Messages use vue-i18n's syntax. Weblate flags most mistakes as you type, and `pnpm locales:check` refuses the rest (see [the locale lint](#the-locale-lint)).

- **Placeholders** such as `{name}`, `{count}` or `{0}` are filled in by the app. Keep every placeholder English has, and move it to wherever your grammar needs it. Never add one English doesn't have.
- **`{!brand}` and the applet placeholders** `{applet.<id>}`, `{applet.<id>.title}` and `{applet.<id>.descriptor}` become the product's and the applets' names. Keep the same ones, as many times as English has them. Never write a name instead: the names aren't final, and the checks refuse them. A name is inserted exactly as it is, so build the sentence so it needn't change form.
- **Special characters:** vue-i18n reads `{`, `}`, `@` and `|` as syntax. To show one, write it the way English does: `{'{'}`, `{'}'}`, `{'@'}` and `{'|'}`.
- **Plain text only:** no HTML or markup (`<`, `>`), no links, URLs or domains English doesn't have, and no linked messages (`@:key`).

## Plural forms

Weblate's JSON files have no plural editor, so a plural message is one string with its forms separated by a bar, `|`. English has two forms:

```
{count} table | {count} tables
```

Your language may have more or fewer. Write them in the order of this table:

| Language                       | Forms, in order  | Which numbers pick each                                                       |
| ------------------------------ | ---------------- | ----------------------------------------------------------------------------- |
| German (`de`)                  | one, other       | one: 1. other: everything else                                                |
| Spanish (`es`)                 | one, many, other | one: 1. many: whole millions (1,000,000, 2,000,000 …). other: everything else |
| French (`fr`)                  | one, many, other | one: 0, 1 and anything below 2. many: whole millions. other: everything else  |
| Japanese (`ja`)                | other            | every number                                                                  |
| Brazilian Portuguese (`pt-BR`) | one, many, other | one: 0, 1 and anything below 2. many: whole millions. other: everything else  |
| Simplified Chinese (`zh-Hans`) | other            | every number                                                                  |

So French writes three forms:

```
{count} table | {count} de tables | {count} tables
```

- **A zero form.** Some English messages start with a form for zero: `No tables | {count} table | {count} tables`. For those, your translation may start with a zero form too, or leave it out. French then writes three or four forms, and Japanese one or two.
- **No plural in English, none in yours.** A message without `|` in English stays one form. To show a bar, write `{'|'}`.
- Keep `{count}` in the forms where English has it.

## Safety text

Some strings decide whether someone deletes data or changes a production database: the safety gate's confirmations, the environment names (`production`, `staging`), protected connections, what AI features and coding agents may read or do, and every button that confirms, deletes, drops, truncates, discards or kills something.

- **Keep the meaning exact.** Never soften "delete", "drop" or "production": deleting isn't "removing" or "tidying up". If English says something can't be undone, say so too.
- **Keep every placeholder in every form.** The lint refuses a safety message that drops one, such as the `{name}` a user types to confirm.
- **A reviewer approves them.** Before a language ships, a named reviewer for it approves these strings in Weblate.

The safety dialogs show the statement, the connection's name and its environment as data, never translated, so a decision always rests on facts a translation can't change. The lint finds the safety keys with `isSafetyKey` in `scripts/locale-messages.mjs`: groups such as `safety.*`, `shell.dialog.*` and `shell.environment.*`, and every key with confirm, delete, drop, truncate, discard, destructive or kill in its name.

## Trying your translation

A language that hasn't shipped yet can be tried in a development build:

1. Set up a checkout of the repository, as the [development setup](./setup.md) describes.
2. Get the translation: check out Weblate's open pull request (`gh pr checkout <number>`), or download your files from Weblate into the `locales/` folders.
3. Run `pnpm dev` for the desktop app, or `pnpm dev:web` for the interface alone in your browser.
4. Pick your language in **Settings → General → Language**. Development builds list every language that has files, plus two pseudo-languages the developers use to find untranslatable text and layouts that don't mirror.

The switch is live. Look for text that is cut off, wraps badly or reads oddly next to the data around it, and fix it in Weblate.

## What isn't translated

- **Data:** database values, SQL, table and column names, file contents and messages from servers are shown as they are, in every language.
- **Text the core writes:** error messages and notifications stay English for now. The app's own sentence around an error is translated; the error under it isn't.
- **Native menu items** such as Edit, Window, About and Quit follow the operating system's language, not {brand}'s setting: Electron can't relabel them while the app runs.
- **Applet descriptors** (`{applet.<id>.descriptor}`) stay English until the names are final.
- **Dates and numbers** use the system's regional format, whatever the interface language.
- **Text already saved,** such as a tab you renamed, stays as it was.
- **The message shown when the app can't start at all** stays English: no settings can be read at that point.

## Missing strings and shipping a language

- **English fills the gaps.** A missing, empty or broken translation shows the English text, never a blank or a key. A partial translation is safe to try.
- **A language ships** in a release once it reaches the bar:
  - at least 90% of English's strings translated and usable;
  - every safety key translated;
  - a named reviewer for the language, who approved the safety keys in Weblate;
  - `pnpm locales:check` passes.
- Until then, a language appears in development builds only. Releases list the shipped languages.
- **When English changes,** Weblate marks the translations of a reworded string as needing editing. A key English removed disappears on Weblate's next push.

## The locale lint

`pnpm locales:check` checks every `locales/<lang>.json` against the `en.json` beside it, and English's own messages too. It runs in `pnpm lint`, and the maintainer runs it on each Weblate pull request. Run it yourself, after `pnpm install`, if you try files locally:

```sh
pnpm locales:check            # errors fail the run; warnings are printed
pnpm locales:check --report   # also how much of English each language translates, and what each folder lacks
pnpm locales:check --fix      # first removes keys English doesn't have and empty messages
```

Each finding names the file, the key and the rule:

```
error    packages/app/src/features/settings/locales/de.json  settings.search.empty  missingParam: {query} is missing: keep every placeholder English has
```

| Rule           | Refuses                                                                                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fileName`     | a file name that isn't a BCP 47 tag written as `Intl` writes it (`pt_BR.json`, `pt-br.json`), English under another name (`en-US.json`), or a pseudo-language |
| `json`         | invalid JSON, a value that isn't a string, or a group of messages where English has one message, or the reverse                                               |
| `syntax`       | a message vue-i18n can't compile, such as an unclosed `{`; English's messages are checked too                                                                 |
| `linked`       | a linked message (`@:key`)                                                                                                                                    |
| `extraParam`   | a placeholder English doesn't have                                                                                                                            |
| `missingParam` | a placeholder English has and the translation lacks; in a plural message, one that is in no form                                                              |
| `brand`        | `{!brand}` and the applet placeholders not the same as English's, as many times                                                                               |
| `productName`  | the product's or an applet's name, written out                                                                                                                |
| `plural`       | the wrong number of forms for the language, or plural forms where English has none                                                                            |
| `markup`       | `<` or `>` that English doesn't have                                                                                                                          |
| `url`          | a link, URL or domain that English doesn't have                                                                                                               |
| `safety`       | a safety message that drops a placeholder from any form                                                                                                       |
| `extraKey`     | a warning, not an error: a key English doesn't have. `--fix` removes it                                                                                       |
| `empty`        | a warning, not an error: an empty message, which shows English anyway. `--fix` removes it                                                                     |

## For maintainers: the Weblate setup

The project lives on Hosted Weblate's free Libre plan, for public, open-source projects. Its settings, which live in Weblate rather than in the repository:

- **Repository:** connected through Weblate's GitHub integration, with branch `dev`, pushes as a pull request against `dev`, and merge style "rebase". A webhook in the repository's settings makes Weblate pull on every push. Weblate never pushes to `dev`: its credential can write only to its own branch.
- **Component discovery,** two add-ons. The app's features use nested JSON ("JSON nested structure file"):

  ```
  File mask: packages/app/src/(?P<component>.+)/locales/(?P<language>[^/.]+)\.json
  Base file: packages/app/src/{{ component }}/locales/en.json
  Name:      {{ component }}
  ```

  The desktop app's main and renderer files use flat keys ("JSON file"):

  ```
  File mask: apps/desktop/src/(?P<component>main|renderer)/locales/(?P<language>[^/.]+)\.json
  Base file: apps/desktop/src/{{ component }}/locales/en.json
  ```

  Check on a throwaway language that the flat files stay flat and the nested ones keep their key order, then delete it.

- **Project settings:**
  - language code style: BCP 47, with a hyphen;
  - translation flags: `vue-format`, and `placeholders:r"\{(brand|applet\.[a-z]+(\.(descriptor|title))?)\}"`;
  - reviews on; new languages added by the maintainer only; automatic translation off (suggestions are fine);
  - the "Cleanup translation files" add-on on;
  - this commit message:

    ```
    chore(i18n): {{ language_name }} translations from Weblate
    ```

- **Languages:** open the first ones listed under [Joining](#joining), and name a reviewer for each when one volunteers.
- **Merging:** merge a Weblate pull request only when it changes nothing but `locales/<lang>.json` files and passes `pnpm locales:check` and `pnpm brand:check`.

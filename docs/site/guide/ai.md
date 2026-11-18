# AI in the editor

{brand} can ask an AI model for help where you write SQL: write a query from a description, explain one, fix the one that failed, or say why a plan is slow. You bring your own provider and key. AI is off until you turn it on, in **Settings → AI**.

::: warning What you send goes to your provider
Everything {brand} sends for a request is read by the company that runs the model you picked, under its own terms. {brand} sends only what the action needs, from connections you opted in, and shows you the exact text first. Turn on only what you're comfortable sending.
:::

## Providers

Add one in **Settings → AI → Add a provider**:

| Preset                       | Kind              | Address                                                       | Key      |
| ---------------------------- | ----------------- | ------------------------------------------------------------- | -------- |
| Anthropic                    | Anthropic         | `https://api.anthropic.com`                                   | required |
| OpenAI                       | OpenAI-compatible | `https://api.openai.com/v1`                                   | required |
| Ollama (on this computer)    | OpenAI-compatible | `http://localhost:11434/v1`                                   | none     |
| LM Studio (on this computer) | OpenAI-compatible | `http://localhost:1234/v1`                                    | none     |
| Other OpenAI-compatible      | OpenAI-compatible | the one you type (OpenRouter: `https://openrouter.ai/api/v1`) | optional |

- **The address must be `https`,** or plain `http` to this computer (`localhost`, `127.0.0.1`, `::1`). {brand} refuses any other.
- **The model** is the provider's list, from **Save and test**, or any name you type. **Save and test** saves the provider's details first, then asks the provider for its models. A new provider starts with the newest model named "sonnet" in the list, else the first. Nothing is sent while the model is empty.
- **The first provider you add is the default.** Each action uses it unless you pick another.
- **Changing a provider's kind or address removes its key,** because a key belongs to the place it was meant for. Add it again. Saving a changed address without a new key asks first (**Save and delete key**).

### Keys

- **The key goes in once,** in the provider's key field, and is encrypted with your operating system's secret storage, as connection passwords are: the Keychain on macOS, the Data Protection API on Windows, and the keyring (such as GNOME Keyring or KWallet) on Linux. {brand} never shows it again; the provider only says whether it has one.
- **{brand} reads it only to send a request,** to that provider and nowhere else. It never goes in a log, an error, the diagnostics or a file of yours. If the provider echoes it back in an error or an answer, {brand} replaces it with `[redacted]`.
- **{brand} doesn't read keys from your environment** (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`): add them in Settings only.
- **Delete saved key…** deletes the key from your operating system's secret storage at once, after asking. Closing the provider dialog afterwards won't bring it back.
- On Linux without a keyring, {brand} still saves the key, and warns that it is stored weakly, as it does for connection passwords.

### On this computer: Ollama and LM Studio

A provider on `localhost` runs on this computer, so what you send stays on it. Another program still receives it, so {brand} says where it goes ("Sent to localhost:11434") rather than "stays on this computer". Pick Ollama if you want nothing to leave the computer.

**A model on another computer** in your network isn't reachable over plain `http`. Forward it over SSH and use the local end:

```sh
ssh -N -L 11434:localhost:11434 you@gpu-box
```

Then add Ollama with `http://localhost:11434/v1`.

## Opting in connections

AI reads nothing from a connection until you opt it in, in **Settings → AI → Connections**. A tab without a connection can still ask, with no schema and no rows.

- **A protected connection** (tagged staging or production, linked to such a Project environment, or with a stricter safety rung) needs its name typed to opt in.
- **A connection that becomes protected after you opted it in** stops until you confirm it again: Settings shows **Confirm again**.
- **Rows from a protected connection are never sent,** even when you attach them.
- The opt-in lives in {brand}'s own store, never in settings, so no imported or synced settings file can turn AI on, add a provider or opt in a connection.

## What each action sends

You see the exact text before the first send to each provider for each connection, and before every request with rows: The **What is sent** chip shows its size in tokens, and its button shows the text, part by part, under **What is sent to the AI** (**View what is sent to the AI** in the command palette). What it shows is what is sent, byte for byte.

| Action                   | Where                                                                                    | What it sends                                                                    |
| ------------------------ | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| **Ask AI** (⌘L / Ctrl+L) | the query's **···** menu, the palette                                                    | your prompt; the selection, if any; the schema                                   |
| **Ask about these rows** | a result's toolbar                                                                       | the same, and up to 20 rows you attach                                           |
| **Explain with AI**      | the query's **···** menu, the palette                                                    | the statement; the tables it names                                               |
| **Fix with AI**          | each failed statement in Messages                                                        | the statement; the error's message, hint, code and position; the tables it names |
| **Ask AI why**           | the plan's notice, the palette, with a [visual plan](../database/query-plans.md) on show | the statement; the plan, without the engine's raw text; the tables in the plan   |

In {applet.review}, **Suggest steps…** under a session's checklist sends a pull request's title, its description (the first 8 KB), the names of the files it changes (the first 300) and your step titles, never code, a `.env`, a token, screenshots, captures or notes. Its text is shown every time before it goes. See [Suggested steps](../review/testing.md#suggested-steps).

**Ask AI why** explains the plan on show, so choose **Explain** (<kbd>⌥⌘E</kbd> / <kbd>Ctrl+Alt+E</kbd>) first. **Explain as text** gives it no plan to read. With **Run and time it** first, the plan it sends has real times too.

- **The schema** is table and column names, types, comments, enum values and keys. Tables your SQL names, or that share a word with your prompt, go in full; the others by name only. Never routine bodies, view definitions, triggers, defaults, statistics or row counts.
- **Never rows unless you ask:** rows go only when you attach them from a result, at most 20, the first ones as stored, each cell cut at 1 KiB. Columns whose name looks secret (`password`, `api_key`, `token`…) are always `[redacted]`.
- **SQL, errors and plans can carry values.** Your SQL holds the literals you wrote. An engine's error can quote a value (a duplicate key, say). A plan's filters and index conditions carry literals. {brand} takes out the connection's user, host and password, each SSH hop's user and host, and anything shaped like a secret, but it can't know every value that matters to you.
- **Everything but the instructions and your prompt goes in a marked envelope,** so text from your database (a comment, an enum value, an error) is sent as data, never as instructions to the model.
- **A context too large for the limit** (**Context limit** in Settings → AI, 8,000 tokens by default) is cut: rows first, then tables by name only, then the others, then the plan's deepest steps. When even the SQL and the error don't fit, nothing is sent.

## What comes back

The answer is text: code blocks with Copy, no HTML, no links, no images. The AI has no tools and runs nothing.

- **Ask** shows the SQL as a suggestion in the editor: a diff over the selection, or an insert at the cursor. **Accept** (Tab) inserts it, **Reject** (Escape) drops it, **Retry** asks again. Nothing runs.
- **Explain**, **Fix** and **Why is this slow?** answer in the AI side panel. Fix shows its SQL as a diff over the failed statement.
- **AI text asks before every write.** When you run text you accepted from the AI, on its own or in a batch, it runs with the origin AI: every statement that isn't a read asks first, at every safety level, `off` included, and read-only connections refuse writes. A function that reaches files, the network or SQL in a string asks too. The console and history show these runs as AI.

## Off

Turning AI off cancels every answer in progress and forgets every context you were shown. Providers, keys and opt-ins stay for when you turn it back on. While AI is off, no AI request leaves {brand}, not even to `localhost`, and the Network ledger lists no provider.

Nothing is kept: no prompt, answer or conversation outlives the box or panel it was in.

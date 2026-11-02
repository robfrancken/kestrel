# ai-assistant

The AI assistant in the editor (WP 5.17, AI-5 to AI-9; plan `.superpowers/plans/2026-10-29-wp-5.16-5.17-ai.md` §3.7). It helps write SQL in a query tab with a provider the user set up in Settings → AI. It is hidden while AI is off.

- **Ask** (⌘L, the query toolbar, the palette, "Ask about these rows" on a result's toolbar): a box above the cursor. The answer's SQL shows in the editor as a suggestion: a diff over the selection, else an insert at the cursor. Accept (Tab) inserts it, Reject (Escape) drops it, Retry (⌘L) asks again.
- **Explain with AI** (the query toolbar, the palette): the selection, or the statement at the cursor, explained in the AI side panel, split at the answer's headings.
- **Why is this slow?** (the plan's toolbar, the palette): the plan on show and its statement, and nothing else of the tab, explained in the same panel under "Where the time goes", "What to try" and "Risks". The plan goes without its raw text, and the core strips its relations' connection ids, and refuses a plan that names another connection, before anything is sent. Only this task sends a plan.
- **Fix with AI** (each failed statement in Messages, the palette): a fix of the failed statement, as a diff over it. When the text there has changed since it failed, it says so instead.

## How it fits in

- **Reaching the tab:** the query feature registers the `queryEditor` shell service (`shell/types.ts`, `QueryEditorHandle`): the selection, the statement at the cursor, a failed statement with its error, the plan, and the editor's `showSuggestion`. Neither feature imports the other; the query toolbar and Messages show the buttons only while `ai.ask`, `ai.explainQuery` and `ai.fixError` are enabled.
- **⌘L in the editor:** CodeMirror binds it to Select line, so the query tab hands it to `ai.ask` before the editor sees it (`query/composables/ai-key.ts`), except while a suggestion shows, when it is the suggestion's Retry.
- **Sending** (`composables/assistant.ts`): every request goes to the core's `ai.context`, which builds the exact text from opted-in connections only and says whether it is blocked and whether it needs review. Review shows the context dialog with Send and Cancel. The core asks for review before the first send for a connection and provider host, and every time rows are attached. Then `ai.complete` sends exactly that context, and the answer streams in as `ai.delta` events until one `ai.finished` (`composables/completion.ts`).
- **Blocked:** the box or panel names the reason (`blocked.*`), with Open Settings → AI where the user can change it there.
- **Rows:** only from a result's toolbar, 1 to 20 (10 at first). The core refuses rows from a protected connection (`protectedRows`), and the box says why.
- **Rendering** (`components/AnswerText.vue`): answers are text only, with `white-space: pre-wrap`, and fenced code goes in `<pre>` with Copy. There is no HTML, no link and no image, so no answer can load a URL. The context dialog shows the exact `system` and `user` text as text.
- **Running AI text:** the assistant never runs anything. Accept marks what it inserts as AI text, and a run that takes in any of it goes with origin `ai`, which asks before every write (`query/composables/run.ts`, `query/plan/flow.ts`). A query tab's editor unmounts while the tab is off screen. The tab keeps the editor's marks with the exact text they apply to, and the next editor restores them only onto the same text. Over changed text, the whole text counts as AI text, so it asks more, never less.
- **SQL from an answer** (`composables/answer.ts`): the first `sql` fence, else the first fence without a language, else the whole answer, trimmed. An answer with code in another language only, or nothing, is "The AI returned no SQL".
- **Off:** `ai.changed` with AI off closes the box, the panel and the dialog. The core stops their runs too.

Nothing is stored: no prompt, answer or conversation outlives the box or the panel.

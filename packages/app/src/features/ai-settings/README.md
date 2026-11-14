# ai-settings

Settings → AI (WP 5.16 plan §3.8, AI-1, AI-3, AI-4): the AI providers and each connection's opt-in as the user
controls them. A suite-wide feature that contributes one settings section, `ai` (order 77, before Agents), and no
commands. The core holds the switch, the providers, their keys and each connection's access (`ai.*`, 2.42.0), never
settings or a connection, so no import or sync can turn them on; it checks them again on every call. This section only
shows and changes them.

## What it shows, top to bottom

1. **Use AI,** off by default. Turning it on shows the data policy first (**Turn on** or **Cancel**; Cancel leaves it
   off). Turning it off needs nothing.
2. **Providers:** each row says where it sends ("Sent to localhost:11434" for a local one, never "stays on this
   computer", Q4; else the host), its model, Key saved or No key, and a **Default** radio. A provider without a model
   (`noModel`), or an Anthropic one without a key (`noKey`), says what blocks it before anything is sent. **Edit** and
   **Remove** (which asks first, since the key goes with it) on each row; **Add a provider** offers the presets of plan
   §3.1.2.
   - The dialog has the name, the base URL (the core refuses anything but `https`, or `http` to loopback, and the
     reason shows), the model (free text, with the models the provider lists offered) and the key.
   - **Keys are write-only.** The key field is a password field that is never filled in. A typed key goes to the core
     once, on Save or Save and test, and the field is emptied; the renderer only ever sees `hasKey`. A saved key
     shows as "A key is saved." with **Replace** and **Delete saved key…**, which asks first. Changing the base URL
     clears it in the core, so saving a changed base URL without a new key asks first.
   - **Save and test** saves the provider first (the core tests what it holds), then lists its models, or shows
     the error. An empty model takes the suggested one: the first listed id containing `sonnet`, else the first
     listed (Q2). It needs AI on.
3. **Connections,** grouped by Project, then No Project (`#app/shared/composables/connection-groups`, shared with
   Settings → Agents), each with **Use with AI**.
   - A connection that isn't protected turns on directly. A protected one (its tag, its policy, or a linked
     environment) opens the typed dialog: what is sent, that its rows never are, and that SQL, errors and plans can
     still carry its values. If the core finds a connection protected where this list didn't (`nameMismatch`), the
     dialog asks for the name after all.
   - A row whose access has `needsConfirm` (it became protected after it was opted in) shows **Confirm again** in place
     of its switch, which always opens the typed dialog.
   - The list is read again on `ai.changed`, `projects.changed` and a saved connection.
4. **Limits:** `ai.maxContextTokens` and `ai.maxOutputTokens`, applied on change, with an inline error when the core
   rejects a value. Their labels live under `settings.setting.ai.*` in this feature's locale.
5. **What is sent:** the data policy, the same text as the turn-on dialog.

Provider names, models, connection and Project names and every error show as text only, with control characters made
visible (`visibleControls`). The context dialog ("View context") belongs to the assistant (WP 5.17, plan PR 7).

## Files

| File                            | What it holds                                                   |
| ------------------------------- | --------------------------------------------------------------- |
| `composables/ai-settings.ts`    | `useAiSettings`: loading, `ai.changed` and the core calls       |
| `composables/providers.ts`      | the presets, `whereSent`, `blockersOf`, `suggestedModel` (pure) |
| `components/AiSection.vue`      | the section                                                     |
| `components/PolicyText.vue`     | the data policy                                                 |
| `components/PolicyDialog.vue`   | the turn-on dialog                                              |
| `components/ProviderList.vue`   | the providers, Default, Add and Remove                          |
| `components/ProviderDialog.vue` | adding and editing a provider, its key and Save and test        |
| `components/AiConnections.vue`  | each connection's opt-in                                        |
| `components/AccessDialog.vue`   | the typed opt-in and Confirm again dialog                       |
| `sections/ai.ts`                | the section's definition                                        |

Test ids: `ai-settings.section`, `ai-settings.intro`, `ai-settings.enabled`, `ai-settings.policy.dialog`,
`ai-settings.policy.<item>`, `ai-settings.policy.cancel`, `ai-settings.policy.confirm`, `ai-settings.policyText`,
`ai-settings.providers.empty`, `ai-settings.providers.noDefault`, `ai-settings.provider.<id>`,
`ai-settings.provider.<id>.where`, `ai-settings.provider.<id>.model`, `ai-settings.provider.<id>.key`,
`ai-settings.provider.<id>.blocker.<noKey | noModel>`, `ai-settings.provider.<id>.default`,
`ai-settings.provider.<id>.edit`, `ai-settings.provider.<id>.remove`, `ai-settings.add.<preset>`,
`ai-settings.remove.dialog`, `ai-settings.remove.cancel`, `ai-settings.remove.confirm`, `ai-settings.provider.dialog`,
`ai-settings.provider.kind`, `ai-settings.provider.name`, `ai-settings.provider.baseUrl`, `ai-settings.provider.model`,
`ai-settings.provider.key`, `ai-settings.provider.key.saved`, `ai-settings.provider.key.replace`,
`ai-settings.provider.key.remove`, `ai-settings.provider.keyCleared`, `ai-settings.provider.test`,
`ai-settings.provider.test.off`, `ai-settings.provider.test.models`, `ai-settings.provider.test.error`,
`ai-settings.provider.error`, `ai-settings.provider.cancel`, `ai-settings.provider.save`,
`ai-settings.connections.empty`, `ai-settings.connections.group.<project id | none>`, `ai-settings.connection.<id>`,
`ai-settings.connection.<id>.use`, `ai-settings.connection.<id>.becameProtected`,
`ai-settings.connection.<id>.confirmAgain`, `ai-settings.access.dialog`, `ai-settings.access.sends`,
`ai-settings.access.again`, `ai-settings.access.rows`, `ai-settings.access.values`, `ai-settings.access.typedName`,
`ai-settings.access.error`, `ai-settings.access.cancel`, `ai-settings.access.confirm`,
`ai-settings.limits.<field>`, `ai-settings.limits.<field>.error`.

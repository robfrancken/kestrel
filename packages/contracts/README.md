# @suite/contracts

Every interface that crosses a package or process boundary in Kestrel: domain types and their zod schemas, errors, the RPC method and event catalogs, the settings schema and the preload API type.

This package imports only `zod`. Vue, Electron and Node imports are forbidden here, and lint enforces it, because the renderer, the core and the main process all load it.

## Changing a contract

The contracts are frozen inside feature branches. A change goes in its own PR named `contracts: <change>`. Additive changes bump the minor version of `CONTRACT_VERSION`; breaking changes bump the major version.

## Public API

### Domain types

Each type is exported twice: as a TypeScript type (`ConnectionConfig`) and as a zod schema with the same name plus `Schema` (`ConnectionConfigSchema`). `src/__tests__/types.test.ts` checks that every schema's output type equals its declared type.

| File                                                     | Contents                                                                                                                                                                                                                                                                                                  |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `applets.ts`                                             | applet ids (`APPLET_IDS`, `isAppletId`), the owner of every pre-suite RPC namespace (`NAMESPACE_OWNERS`) and `catalogNameProblems`, which keeps a later applet's names under its own id (02 §5)                                                                                                           |
| `connections.ts`                                         | connections, drafts, groups, SSH hops, known hosts, environments, safe-mode levels, connection state, external import, startup SQL and pre-connect commands (`PreConnectCommand`, `PRE_CONNECT_LIMITS`, `ENV_NAME_PATTERN`, `SECRET_NAME_PATTERN`)                                                        |
| `drivers.ts`                                             | `EngineId`, `ObjectKind`, `DriverCapabilities` (with the optional `features`, `DRIVER_FEATURES`), `ConnectionFieldSpec`, `DriverInfo`                                                                                                                                                                     |
| `objects.ts`                                             | object references, schema tree nodes, completion schema                                                                                                                                                                                                                                                   |
| `structure.ts`                                           | table structure, column and index definitions, structure operations, and `schema.tables`'s answer (`SchemaTablesSchema`, `capSchemaTables`, `SCHEMA_TABLES_MAX`, `SCHEMA_TABLES_MAX_BYTES`, WP 5.8)                                                                                                       |
| `values.ts`                                              | `CellValue`, `TaggedValue`, `CellKind`, `ColumnMeta`, `RowRange`                                                                                                                                                                                                                                          |
| `results.ts`, `filters.ts`, `edits.ts`                   | result info, filters and sorting, row changes                                                                                                                                                                                                                                                             |
| `safety.ts`                                              | `Classification`, `StatementSummary`, `ConfirmationRequired`, `DEFAULT_SAFE_MODE_LEVELS`                                                                                                                                                                                                                  |
| `history.ts`, `workspace.ts`                             | history, saved queries, workspace (one part per applet), drafts, UI state                                                                                                                                                                                                                                 |
| `transfer.ts`, `prompts.ts`, `console.ts`, `sessions.ts` | jobs and transfer, prompts, console log, sessions                                                                                                                                                                                                                                                         |
| `themes.ts`                                              | theme token lists (`UI_TOKENS`, `EDITOR_TOKENS`, `GRID_TOKENS`, `ENV_TOKENS`, `THEME_GROUPS`), the colour ladder (`THEME_LADDER`), colours, theme ids (and `RETIRED_THEME_IDS`), `Theme`, `ResolvedTheme`, `ThemeFile`, problems, summaries and import results                                            |
| `ui.ts`                                                  | `PreloadApi`, `MenuModel`, `MenuModelItem`, `OpenRequest`, `KeybindingSpec`                                                                                                                                                                                                                               |
| `protection.ts`                                          | risk classes, rungs and `rungRank`/`stricterRung`, the personal ladder (`DEFAULT_SAFETY_LADDER`), team floors and `mergeFloors`, `effectivePolicy`/`isProtected`, approval and preview requests (suite principles §4)                                                                                     |
| `egress.ts`                                              | egress purposes and sources, Network ledger rows, `EGRESS_DENIED` data (suite principles §3)                                                                                                                                                                                                              |
| `timeline.ts`, `notifications.ts`                        | the Project timeline (events, filters, pages, retention) and `SuiteNotification` (suite principles §6, §7)                                                                                                                                                                                                |
| `handoffs.ts`, `links.ts`                                | the hand-off catalogue with strict payload schemas (`HANDOFF_CATALOGUE`, `handoffSpec`), and deep links (`parseDeepLink`, `formatDeepLink`), which take the scheme as a parameter (suite principles §5)                                                                                                   |
| `sql-files.ts`                                           | the `.sql` files behind query tabs (`sqlFiles.*`): encodings, line endings, file versions, write and stat results, `SQL_FILE_MAX_BYTES`, `SQL_FILE_STAT_MAX` and `SQL_FILE_INVALID_REASONS` (database 1.x §6.2)                                                                                           |
| `explain.ts`, `activity.ts`, `bounded.ts`                | normalised plans (`ExplainPlan`, `ExplainNode`, highlights, `EXPLAIN_*` limits, a depth-bounded node schema) and plan exports (`ExplainExport`, `EXPLAIN_EXPORT_FORMATS`, WP 5.9), server sessions, locks, status and variables, kill targets, and the capped `BoundedList` (WP 4.1 for WPs 5.9 and 5.10) |
| `users.ts`, `security-capabilities.ts`, `diff.ts`        | principals, privileges and `SecurityOperation`s, the connection's own account and `PASSWORD_MASK`; what a driver can do with accounts and privileges (`SecurityCapabilities`, `PRIVILEGE_PATTERN`, WP 5.11); schema scopes, diff options, items and results (WP 4.1 for WPs 5.11 and 5.12)                |
| `params.ts`, `cloud.ts`                                  | query parameters (`QueryParams`, `PARAMETER_STYLES`, `QUERY_PARAM_KEY_PATTERN`, `QUERY_PARAMS_MAX`) and cloud tunnels and sign-in (`TunnelConfig`, `AuthConfig`, `cloudConflicts`) (WP 4.1 for WPs 5.13 and 5.19)                                                                                         |
| `snippets.ts`                                            | the snippets library (`Snippet`, the setting `snippets.library`, one prefix per scope) and snippet files (`SnippetFile`, `parseSnippetFile`, `serializeSnippetFile`, `SNIPPET_FILE_INVALID_REASONS`, the `SNIPPET*` limits) (WP 5.13)                                                                     |
| `diagram.ts`                                             | ER diagram exports (`DiagramExport`, `DIAGRAM_EXPORT_FORMATS`, `DIAGRAM_EXPORT_MAX_BYTES`; the params schema is shared with `explain.export`'s) (WP 5.8)                                                                                                                                                  |
| `charts.ts`                                              | result charts' data and exports (`ChartData`, `ChartSampling`, `CHART_POINTS_MAX`, `CHART_CATEGORIES_MAX`, `CHART_LABEL_MAX_LENGTH`, `ChartExport`, `CHART_EXPORT_FORMATS`, `CHART_EXPORT_MAX_BYTES`); the chart itself is `ChartSpec` in `history.ts` (WP 5.15)                                          |

### Errors

- `SuiteError`, `SuiteErrorCode`, `SUITE_ERROR_CODES`, `SuiteErrorSchema`: the error every failed request rejects with.
- `SuiteErrorException`: a throwable `SuiteError`. Code throws this class; ports carry the plain object.
- `suiteError(code, message, extras?)`: creates a `SuiteErrorException`. `retryable` defaults to `false`.
- `isSuiteError(value)`: true for a plain `SuiteError` and for a `SuiteErrorException`.
- `toPlainSuiteError(error)`: a plain copy with only the contract's fields, safe to post on a port.
- `toSuiteError(value, fallbackMessage?)`: wraps anything thrown. An unknown error becomes `INTERNAL` with a generic message, so its text never crosses a port.

### RPC catalogs

- `CORE_METHODS`: method name → `{ params, result, impl }`. `params` and `result` are zod schemas; `impl` names the work package that implements the method in the core.
- `CORE_EVENTS`: event name → `{ payload, routing }`, where routing is `'broadcast'` or `'origin'`.
- `MAIN_METHODS`, `MAIN_EVENTS`: the `main.*` API the core calls on the main process.
- `CoreMethods`, `MainMethods`, `CoreEvents`, `EventPayload`, `BroadcastEvent`, `RoutedEvent`: types derived from the catalogs.
- `MethodSpec`, `EventSpec`, `method()`, `event()`, `NoParams`, `VoidResult`, `ParamsOf`, `ParsedParamsOf`, `ResultOf`, `PayloadOf`: the building blocks `@suite/rpc` uses.

### Settings

- `SettingsSchema`: every v1 setting with its default.
- `Settings`, `SettingKey`, `SETTING_KEYS`, `SettingKeySchema`.
- `defaultSettings()`: a fresh object with every default.
- `parseSettingValue(key, value)`: validates one value. Throws `INVALID_INPUT` if the value is invalid.

### Versions

- `CONTRACT_VERSION`: the contract's semver, `2.14.0`.
- `contractMajor(version)`: the major version, or `null` if the string isn't semver.

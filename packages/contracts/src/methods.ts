import { z } from 'zod';

import {
  KillModeSchema,
  ProcessIdSchema,
  SERVER_VARIABLES_MAX,
  ServerLockListSchema,
  ServerProcessListSchema,
  ServerStatusSchema,
  ServerVariableSchema,
} from './activity';
import { ACCOUNTS_METHODS } from './accounts';
import { CODE_METHODS } from './applets/code/methods';
import { SITES_METHODS } from './applets/sites/methods';
import { REVIEW_METHODS } from './applets/review/methods';
import { DEPLOY_METHODS } from './applets/deploy/methods';
import { MONITOR_METHODS } from './applets/monitor/methods';
import { CAPTURE_METHODS } from './capture';
import { MCP_METHODS } from './mcp';
import { AI_METHODS } from './ai';
import { PLUGINS_METHODS } from './plugins';
import { SYNC_METHODS } from './sync';
import { method, NoParams, VoidResult, type ParamsOf, type ResultOf } from './catalog';
import { CLOUD_TOOLS, CloudToolStatusSchema, KubeContextSchema, KubeTargetSchema } from './cloud';
import {
  ConnectionConfigSchema,
  EnvironmentTagSchema,
  ConnectionDraftSchema,
  ConnectionGroupSchema,
  ConnectionInfoSchema,
  ConnectionStateSchema,
  DetectedExternalSourceSchema,
  ExternalSourceSchema,
  ImportCandidateSchema,
  KnownHostSchema,
  SafetyLevelInfoSchema,
  SshConfigHostSchema,
  TestResultSchema,
} from './connections';
import { DriverInfoSchema, EngineIdSchema, ObjectKindSchema } from './drivers';
import {
  CONNECTION_PROPOSALS_MAX,
  ConnectionFromEnvSchema,
  ConnectionProposalIdSchema,
  ConnectionProposalSchema,
  EnvPasswordSourceSchema,
} from './env-connection';
import {
  DiffIdSchema,
  DiffOptionsSchema,
  DiffSelectionSchema,
  SchemaDiffSchema,
  SchemaScopeSchema,
} from './diff';
import { RowChangeSchema } from './edits';
import { LedgerEntrySchema } from './egress';
import { SuiteErrorSchema } from './errors';
import { ChartDataSchema, ChartExportSchema } from './charts';
import { DiagramExportSchema } from './diagram';
import { ExplainExportSchema, ExplainPlanSchema, ExplainSqlSchema } from './explain';
import { FilterGroupSchema, SortSpecSchema } from './filters';
import {
  ChartSpecSchema,
  HistoryEntrySchema,
  HistoryQuerySchema,
  SavedQueryFolderSchema,
  SavedQuerySchema,
} from './history';
import { SuiteNotificationSchema } from './notifications';
import { CompletionSchemaSchema, ObjectRefSchema, SchemaInfoSchema, SchemaNodeSchema } from './objects';
import {
  EnvironmentKeySchema,
  ProjectDetectionSchema,
  ProjectLinkRefSchema,
  ProjectPatchSchema,
  ProjectSchema,
  ResolvedEnvironmentSchema,
} from './projects';
import { QueryParamsSchema } from './params';
import { PromptResponseSchema } from './prompts';
import { EffectiveSafetyPolicySchema } from './protection';
import { ResultInfoSchema } from './results';
import { ConfirmationRequiredSchema, RunOriginSchema, StatementSummarySchema } from './safety';
import { ServerDraftSchema, ServerSchema, ServerTestResultSchema } from './servers';
import { SessionKeySchema, SessionStateSchema } from './sessions';
import { SettingKeySchema, SettingsSchema } from './settings';
import { SNAPSHOTS_METHODS } from './snapshots';
import { SnippetFileEntryListSchema, SnippetFileReadSchema } from './snippets';
import {
  SQL_FILE_FORGET_KEEP_MAX,
  SQL_FILE_STAT_MAX,
  SqlFileEncodingSchema,
  SqlFileEolSchema,
  SqlFileExpectSchema,
  SqlFileReadSchema,
  SqlFileStatSchema,
  SqlFileWriteResultSchema,
} from './sql-files';
import {
  DataTypeSpecSchema,
  SchemaTablesSchema,
  StructureOperationSchema,
  TableStructureSchema,
} from './structure';
import { TIMELINE_PAGE_MAX, TimelineFilterSchema, TimelinePageSchema } from './timeline';
import {
  DbPrincipalListSchema,
  PrincipalRefSchema,
  PrivilegeGrantListSchema,
  SecurityOperationsSchema,
} from './users';
import {
  CustomThemeIdSchema,
  ResolvedThemeSchema,
  ThemeFileSchema,
  ThemeIdSchema,
  ThemeImportResultSchema,
  ThemeProblemSchema,
  ThemeSummarySchema,
} from './themes';
import {
  BackupOptionsSchema,
  CsvImportOptionsSchema,
  CsvPreviewSchema,
  ExportFormatSchema,
  ExportOptionsSchema,
  ExportSourceSchema,
  ImportTargetSchema,
  JobInfoSchema,
  RestoreOptionsSchema,
  ToolStatusSchema,
} from './transfer';
import { CellValueSchema, RowRangeSchema, RowsSchema } from './values';
import { DraftSchema, WorkspaceStateSchema } from './workspace';

// Spec 02 §5: every core RPC method, with its params and result schemas and the WP that implements it in the core.
// The suite integration work packages are numbered 7.x (I1 = 7.1 … I4 = 7.4); the core implements projects.* and
// servers.* in I2, so their impl is '7.2'. The theming work packages are numbered 9.x (T1 = 9.1 … T3 = 9.3), the
// database 1.x work packages 10.x, and the suite principles and shell work packages 11.x (F1 = 11.1 … F4 = 11.4).

const byId = z.object({ id: z.string() });
/**
 * A draft to save or test; B7 (2.72.0): its password from a site's `.env` instead, never both. 2.84.0: or from a
 * Project's root `.env`, or from an agent's proposal.
 */
const withEnvPassword = z
  .object({ draft: ConnectionDraftSchema, passwordFrom: EnvPasswordSourceSchema.optional() })
  .refine(
    ({ draft, passwordFrom }) => passwordFrom === undefined || draft.secrets?.dbPassword === undefined,
    'A password from .env or a proposal, or one typed: never both',
  );
const connection = { connectionId: z.string() };
const project = { projectId: z.string() };
const nullableDatabase = { database: z.string().nullable() };
const confirmationToken = { confirmationToken: z.string().optional() };
const jobStarted = z.object({ jobId: z.string() });
const exported = z.object({ count: z.number().int().nonnegative() });
const connectionMoves = z.object({
  items: z.array(z.object({ id: z.string(), groupId: z.string().nullable(), order: z.number() })),
});
const groupMoves = z.object({
  items: z.array(z.object({ id: z.string(), parentId: z.string().nullable(), order: z.number() })),
});
const savedQueryMoves = z.object({
  items: z.array(z.object({ id: z.string(), folderId: z.string().nullable(), order: z.number() })),
});

export const AppInfoSchema = z.object({
  appVersion: z.string(),
  contractVersion: z.string(),
  platform: z.enum(['darwin', 'win32', 'linux']),
  arch: z.string(),
  dataDir: z.string(),
  // Database 1.x §6.1: the renderer shows paths under it with `~`.
  homeDir: z.string(),
  secretStorage: z.object({ available: z.boolean(), backend: z.string(), weak: z.boolean() }),
});

// The pickers' parameters follow the cloud fields' rules (WP 5.19 plan §3.1.4): the core passes them to kubectl.
const noControl = (text: string): boolean => !/\p{Cc}/u.test(text);
/** An absolute path (POSIX, a Windows drive or a UNC share), or null for the default kubeconfig. */
const kubeconfig = z
  .string()
  .min(1)
  .max(4096)
  .refine(noControl, 'A kubeconfig path has no control character')
  .refine((path) => /^(\/|[A-Za-z]:[\\/]|\\\\)/.test(path), 'A kubeconfig path is absolute')
  .nullable();
/** A context name: no control character and no leading `-`, so it can't read as an option. */
const kubeContext = z
  .string()
  .min(1)
  .max(253)
  .refine(
    (name) => noControl(name) && !name.startsWith('-'),
    'A context name has no control character or leading -',
  )
  .nullable();
/** A DNS-1123 label. */
const kubeNamespace = z.string().regex(/^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/);

export const CORE_METHODS = {
  // §5.1 app
  'app.info': method(NoParams, AppInfoSchema, '1.7'),
  'app.diagnostics': method(NoParams, z.object({ text: z.string() }), '1.7'),

  // §5.2 drivers
  'drivers.list': method(NoParams, z.array(DriverInfoSchema), '1.6'),

  // §5.3 settings
  'settings.get': method(NoParams, SettingsSchema, '1.7'),
  'settings.set': method(z.object({ key: SettingKeySchema, value: z.unknown() }), SettingsSchema, '1.7'),
  'settings.reset': method(z.object({ keys: z.array(SettingKeySchema).optional() }), SettingsSchema, '1.7'),

  // §5.4 connections
  'connections.list': method(
    NoParams,
    z.object({ connections: z.array(ConnectionConfigSchema), groups: z.array(ConnectionGroupSchema) }),
    '1.7',
  ),
  'connections.get': method(byId, ConnectionConfigSchema, '1.7'),
  // B7 (2.72.0): `passwordFrom` takes the password from the site's `.env` the form was filled from, in the core, never
  // with one in `draft.secrets` too. INVALID_INPUT `envChanged` when `.env` no longer holds it. 2.84.0: a Project's
  // `.env` likewise; a proposal's password, `proposalGone` once the proposal is, and a save ends the proposal.
  'connections.save': method(withEnvPassword, ConnectionConfigSchema, '1.7'),
  'connections.delete': method(byId, VoidResult, '1.7'),
  'connections.duplicate': method(byId, ConnectionConfigSchema, '1.7'),
  'connections.move': method(connectionMoves, VoidResult, '1.7'),
  'connections.parseUrl': method(
    z.object({ url: z.string() }),
    // Neither a cloud tunnel, cloud sign-in nor a saved Server is ever set from a URL (WP 4.1, E16; 2.55.0): the
    // schema drops them.
    z.object({
      draft: ConnectionDraftSchema.omit({ tunnel: true, auth: true, sshServerId: true }).partial(),
      warnings: z.array(z.string()),
    }),
    '1.7',
  ),
  'connections.exportFile': method(
    z.object({ ids: z.array(z.string()), filePath: z.string() }),
    z.object({ count: z.number() }),
    '1.7',
  ),
  'connections.importFile': method(
    z.object({ filePath: z.string() }),
    z.object({
      imported: z.array(z.string()),
      skipped: z.array(z.object({ name: z.string(), reason: z.string() })),
    }),
    '1.7',
  ),
  'connections.test': method(withEnvPassword, TestResultSchema, '1.6'),
  // B7 (2.72.0; WP 13.23): the connection form filled from a site's `.env`, read in the core; nothing is saved.
  // INVALID_INPUT with an ENV_CONNECTION_REASONS reason when it can't be.
  // 2.84.0: or a Project's root `.env`, its link the Project's Local environment (or its first non-production one).
  'connections.fromEnv': method(
    z.union([
      z.strictObject({ siteId: z.string().min(1).max(64) }),
      z.strictObject({ projectId: z.string().min(1).max(64) }),
    ]),
    ConnectionFromEnvSchema,
    '13.23',
  ),
  // 2.84.0: the connections agents proposed over MCP (bridge.proposeConnection) that wait for the user, newest first.
  // The core holds them in memory only, each gone CONNECTION_PROPOSAL_TTL_MS after it was made, on dismiss, or once
  // saved with its password. A dismiss of one that's gone already does nothing.
  'connections.proposals.list': method(
    NoParams,
    z.array(ConnectionProposalSchema).max(CONNECTION_PROPOSALS_MAX),
    '5.18',
  ),
  'connections.proposals.dismiss': method(
    z.strictObject({ id: ConnectionProposalIdSchema }),
    VoidResult,
    '5.18',
  ),
  // WP 5.19 (2.45.0, 02 §5.av): the connection form's cloud pickers, from the user's own cloud tools. `kubeconfig` is a
  // path the user chose (granted for 'key'), or null for the default.
  'connections.cloud.tools': method(
    NoParams,
    // One per cloud tool (2.75.0: CLOUD_TOOLS.length, the Cloud SQL Auth Proxy among them).
    z.object({ tools: z.array(CloudToolStatusSchema).max(CLOUD_TOOLS.length) }),
    '5.19',
  ),
  'connections.cloud.awsProfiles': method(
    NoParams,
    z.object({ profiles: z.array(z.string().max(128)).max(500) }),
    '5.19',
  ),
  'connections.cloud.kubeContexts': method(
    z.object({ kubeconfig }),
    z.object({ contexts: z.array(KubeContextSchema).max(500) }),
    '5.19',
  ),
  'connections.cloud.kubeNamespaces': method(
    z.object({ kubeconfig, context: kubeContext }),
    z.object({ namespaces: z.array(z.string().max(63)).max(1000), listable: z.boolean() }),
    '5.19',
  ),
  'connections.cloud.kubeTargets': method(
    z.object({ kubeconfig, context: kubeContext, namespace: kubeNamespace }),
    z.object({ targets: z.array(KubeTargetSchema).max(1000) }),
    '5.19',
  ),
  'connections.open': method(byId, ConnectionInfoSchema, '1.6'),
  'connections.close': method(byId, VoidResult, '1.6'),
  'connections.state': method(
    byId,
    z.object({ state: ConnectionStateSchema, error: SuiteErrorSchema.nullable() }),
    '1.6',
  ),
  'connections.external.detect': method(
    NoParams,
    z.object({ sources: z.array(DetectedExternalSourceSchema) }),
    '2.8',
  ),
  'connections.external.read': method(
    z.object({ source: ExternalSourceSchema, path: z.string().optional(), includeSecrets: z.boolean() }),
    z.object({ candidates: z.array(ImportCandidateSchema) }),
    '2.8',
  ),
  'connections.external.import': method(
    z.object({
      items: z.array(z.object({ key: z.string(), draft: ConnectionDraftSchema })),
      groupId: z.string().nullable(),
    }),
    z.object({
      imported: z.array(z.string()),
      skipped: z.array(z.object({ key: z.string(), reason: z.string() })),
    }),
    '2.8',
  ),

  // §5.5 groups
  'groups.save': method(
    z.object({ group: ConnectionGroupSchema.omit({ id: true }).extend({ id: z.string().optional() }) }),
    ConnectionGroupSchema,
    '1.7',
  ),
  'groups.delete': method(
    z.object({ id: z.string(), moveChildrenTo: z.string().nullable() }),
    VoidResult,
    '1.7',
  ),
  'groups.reorder': method(groupMoves, VoidResult, '1.7'),

  // §5.6 ssh and known hosts
  'ssh.configHosts': method(NoParams, z.array(SshConfigHostSchema), '1.6'),
  'knownHosts.list': method(NoParams, z.array(KnownHostSchema), '1.7'),
  'knownHosts.remove': method(byId, VoidResult, '1.7'),

  // §5.7 prompts
  'prompts.respond': method(
    z.object({ promptId: z.string(), response: PromptResponseSchema }),
    VoidResult,
    '1.6',
  ),

  // §5.8 schema
  'schema.databases': method(z.object(connection), z.array(z.string()), '1.6'),
  'schema.schemas': method(
    z.object({ ...connection, ...nullableDatabase }),
    z.array(SchemaInfoSchema),
    '1.6',
  ),
  'schema.objects': method(
    z.object({
      ...connection,
      ...nullableDatabase,
      schema: z.string().nullable(),
      kinds: z.array(ObjectKindSchema).optional(),
    }),
    z.array(SchemaNodeSchema),
    '1.6',
  ),
  'schema.table': method(z.object({ ref: ObjectRefSchema }), TableStructureSchema, '1.6'),
  // WP 5.8 (ER diagrams): every table (kind `table`; no views or partitions) of one scope, each as schema.table
  // describes it, in schema.objects order. The core reads them with Introspector.tables where the driver has it, else
  // one by one, and caches each table as schema.table does. `truncated` when the scope has more than
  // SCHEMA_TABLES_MAX tables, or the answer would pass SCHEMA_TABLES_MAX_BYTES (capSchemaTables).
  'schema.tables': method(
    z.object({ ...connection, ...nullableDatabase, schema: z.string().nullable() }),
    SchemaTablesSchema,
    '5.8',
  ),
  'schema.ddl': method(z.object({ ref: ObjectRefSchema }), z.object({ sql: z.string() }), '1.6'),
  'schema.search': method(
    z.object({
      ...connection,
      query: z.string(),
      kinds: z.array(ObjectKindSchema).optional(),
      limit: z.number().int().positive(),
    }),
    z.object({
      items: z.array(
        z.object({ ref: ObjectRefSchema, score: z.number(), highlights: z.array(z.number().int()) }),
      ),
    }),
    '1.6',
  ),
  'schema.completion': method(
    z.object({ ...connection, ...nullableDatabase, schema: z.string().nullable() }),
    CompletionSchemaSchema,
    '1.6',
  ),
  'schema.types': method(
    z.object({ ...connection, ...nullableDatabase }),
    z.array(DataTypeSpecSchema),
    '1.6',
  ),
  'schema.refresh': method(
    z.object({
      ...connection,
      database: z.string().nullable().optional(),
      schema: z.string().nullable().optional(),
    }),
    VoidResult,
    '1.6',
  ),

  // §5.9 sessions
  'sessions.configure': method(
    z.object({
      ...connection,
      sessionKey: SessionKeySchema,
      database: z.string().nullable().optional(),
      schema: z.string().nullable().optional(),
    }),
    SessionStateSchema,
    '1.6',
  ),
  'sessions.state': method(
    z.object({ ...connection, sessionKey: SessionKeySchema }),
    SessionStateSchema,
    '1.6',
  ),
  'sessions.close': method(
    z.object({
      ...connection,
      sessionKey: SessionKeySchema,
      transaction: z.enum(['commit', 'rollback']).optional(),
    }),
    VoidResult,
    '1.6',
  ),

  // §5.10 query
  'query.run': method(
    z.object({
      ...connection,
      sessionKey: SessionKeySchema,
      database: z.string().nullable().optional(),
      sql: z.string(),
      sqlOffset: z.number().int().nonnegative(),
      // WP 5.17 (2.42.0): `ai` when the text runs AI-written SQL the user accepted; the gate, the console and history
      // get it. Default `editor`.
      origin: RunOriginSchema.optional(),
      // WP 4.1 for WP 5.13 (params.ts): values by key. The core refuses any until 5.13. A key the text uses without a
      // value is INVALID_INPUT `missingParameter`; a `large` value or a cut `binary` is `unbindableValue` (both with
      // `data.key`).
      params: QueryParamsSchema.optional(),
      options: z
        .object({
          stopOnError: z.boolean().optional(),
          maxRows: z.number().int().nonnegative().optional(),
          explain: z.boolean().optional(),
        })
        .optional(),
      ...confirmationToken,
    }),
    z.union([
      z.object({
        status: z.literal('started'),
        runId: z.string(),
        statements: z.array(StatementSummarySchema),
      }),
      ConfirmationRequiredSchema,
    ]),
    '1.6',
  ),
  'query.cancel': method(z.object({ runId: z.string() }), VoidResult, '1.6'),

  // §5.11 results
  'results.info': method(z.object({ resultId: z.string() }), ResultInfoSchema, '1.6'),
  'results.rows': method(
    z.object({
      resultId: z.string(),
      offset: z.number().int().nonnegative(),
      limit: z.number().int().nonnegative().max(5000),
    }),
    z.object({ offset: z.number().int(), rows: RowsSchema }),
    '1.6',
  ),
  'results.cell': method(
    z.object({
      resultId: z.string(),
      row: z.number().int().nonnegative(),
      column: z.number().int().nonnegative(),
    }),
    z.object({ value: CellValueSchema }),
    '1.6',
  ),
  'results.view': method(
    z.object({ resultId: z.string(), sort: z.array(SortSpecSchema), filterText: z.string().nullable() }),
    ResultInfoSchema,
    '1.6',
  ),
  'results.copy': method(
    z.object({
      resultId: z.string(),
      ranges: z.array(RowRangeSchema),
      format: z.enum(['tsv', 'csv', 'json', 'markdown', 'sqlInsert']),
      includeHeaders: z.boolean(),
      tableName: z.string().optional(),
    }),
    z.object({ text: z.string() }),
    '1.6',
  ),
  'results.saveCell': method(
    z.object({
      resultId: z.string(),
      row: z.number().int().nonnegative(),
      column: z.number().int().nonnegative(),
      filePath: z.string(),
    }),
    VoidResult,
    '1.6',
  ),
  'results.close': method(z.object({ resultIds: z.array(z.string()) }), VoidResult, '1.6'),

  // §5.12 table
  'table.page': method(
    z.object({
      ref: ObjectRefSchema,
      filters: FilterGroupSchema.nullable(),
      sort: z.array(SortSpecSchema),
      offset: z.number().int().nonnegative(),
      limit: z.number().int().nonnegative().max(100_000),
      columns: z.array(z.string()).optional(),
    }),
    z.object({ result: ResultInfoSchema, sql: z.string(), rows: RowsSchema }),
    '1.6',
  ),
  'table.count': method(
    z.object({
      ref: ObjectRefSchema,
      filters: FilterGroupSchema.nullable(),
      mode: z.enum(['estimate', 'exact']),
    }),
    z.object({ count: z.number(), exact: z.boolean() }),
    '1.6',
  ),
  'table.sql': method(
    z.object({
      ref: ObjectRefSchema,
      filters: FilterGroupSchema.nullable(),
      sort: z.array(SortSpecSchema),
      offset: z.number().int().nonnegative(),
      limit: z.number().int().nonnegative(),
    }),
    z.object({ sql: z.string() }),
    '1.6',
  ),
  'table.key': method(
    z.object({ ref: ObjectRefSchema }),
    z.object({ keyColumns: z.array(z.string()).nullable(), reason: z.literal('noKey').nullable() }),
    '1.6',
  ),

  // §5.13 edits
  'edits.preview': method(
    z.object({ ref: ObjectRefSchema, changes: z.array(RowChangeSchema) }),
    z.object({ statements: z.array(z.string()), confirmation: ConfirmationRequiredSchema.nullable() }),
    '1.6',
  ),
  'edits.commit': method(
    z.object({ ref: ObjectRefSchema, changes: z.array(RowChangeSchema), ...confirmationToken }),
    z.union([
      z.object({
        status: z.literal('applied'),
        results: z.array(
          z.object({
            index: z.number().int(),
            rowsAffected: z.number(),
            row: z.record(z.string(), CellValueSchema).nullable(),
          }),
        ),
      }),
      ConfirmationRequiredSchema,
    ]),
    '1.6',
  ),

  // §5.14 structure
  'structure.preview': method(
    z.object({ ...connection, ...nullableDatabase, op: StructureOperationSchema }),
    z.object({
      statements: z.array(z.string()),
      warnings: z.array(z.string()),
      transactional: z.boolean(),
      confirmation: ConfirmationRequiredSchema.nullable(),
    }),
    '1.6',
  ),
  'structure.apply': method(
    z.object({ ...connection, ...nullableDatabase, op: StructureOperationSchema, ...confirmationToken }),
    z.union([
      z.object({ status: z.literal('applied'), executed: z.number().int() }),
      ConfirmationRequiredSchema,
    ]),
    '1.6',
  ),

  // §5.15 safety
  'safety.classify': method(
    z.object({ ...connection, sql: z.string() }),
    z.object({ statements: z.array(StatementSummarySchema) }),
    '1.6',
  ),
  'safety.level': method(z.object(connection), SafetyLevelInfoSchema, '1.6'),

  // §5.16 history
  'history.search': method(HistoryQuerySchema, z.array(HistoryEntrySchema), '1.7'),
  'history.delete': method(z.object({ ids: z.array(z.string()) }), VoidResult, '1.7'),
  'history.clear': method(z.object({ connectionId: z.string().optional() }), VoidResult, '1.7'),

  // §5.17 savedQueries
  'savedQueries.list': method(
    NoParams,
    z.object({ queries: z.array(SavedQuerySchema), folders: z.array(SavedQueryFolderSchema) }),
    '1.7',
  ),
  // WP 5.15: a save without `meta` keeps the stored one (a save of the SQL keeps its chart); `meta: {}` clears it.
  'savedQueries.save': method(
    z.object({
      query: SavedQuerySchema.omit({ id: true, createdAt: true, updatedAt: true }).extend({
        id: z.string().optional(),
      }),
    }),
    SavedQuerySchema,
    '1.7',
  ),
  'savedQueries.delete': method(byId, VoidResult, '1.7'),
  'savedQueries.saveFolder': method(
    z.object({ folder: SavedQueryFolderSchema.omit({ id: true }).extend({ id: z.string().optional() }) }),
    SavedQueryFolderSchema,
    '1.7',
  ),
  'savedQueries.deleteFolder': method(byId, VoidResult, '1.7'),
  'savedQueries.move': method(savedQueryMoves, VoidResult, '1.7'),

  // §5.18 workspace, drafts, uiState
  'workspace.load': method(z.object({ windowId: z.string() }), WorkspaceStateSchema.nullable(), '1.7'),
  'workspace.save': method(z.object({ state: WorkspaceStateSchema }), VoidResult, '1.7'),
  'workspace.listWindows': method(NoParams, z.array(z.string()), '1.7'),
  'workspace.deleteWindow': method(z.object({ windowId: z.string() }), VoidResult, '1.7'),
  'drafts.get': method(z.object({ tabId: z.string() }), DraftSchema.nullable(), '1.7'),
  'drafts.save': method(z.object({ draft: DraftSchema }), VoidResult, '1.7'),
  'drafts.delete': method(z.object({ tabId: z.string() }), VoidResult, '1.7'),
  'uiState.get': method(z.object({ key: z.string() }), z.object({ value: z.unknown() }), '1.7'),
  'uiState.set': method(z.object({ key: z.string(), value: z.unknown() }), VoidResult, '1.7'),

  // §5.19 transfer and jobs
  'transfer.export': method(
    z.object({
      source: ExportSourceSchema,
      format: ExportFormatSchema,
      options: ExportOptionsSchema,
      filePath: z.string(),
    }),
    jobStarted,
    '2.5',
  ),
  'transfer.csvPreview': method(
    z.object({
      filePath: z.string(),
      options: CsvImportOptionsSchema.partial().optional(),
      targetEngine: EngineIdSchema,
    }),
    CsvPreviewSchema,
    '2.5',
  ),
  'transfer.importCsv': method(
    z.object({
      filePath: z.string(),
      target: ImportTargetSchema,
      mapping: z.array(z.object({ source: z.number().int().nonnegative(), target: z.string() })),
      options: CsvImportOptionsSchema,
      ...confirmationToken,
    }),
    z.union([jobStarted, ConfirmationRequiredSchema]),
    '2.5',
  ),
  'transfer.runSqlFile': method(
    z.object({
      ...connection,
      ...nullableDatabase,
      filePath: z.string(),
      stopOnError: z.boolean(),
      ...confirmationToken,
    }),
    z.union([jobStarted, ConfirmationRequiredSchema]),
    '2.5',
  ),
  'transfer.tools': method(z.object(connection), z.array(ToolStatusSchema), '2.5'),
  'transfer.backup': method(
    z.object({ ...connection, ...nullableDatabase, filePath: z.string(), options: BackupOptionsSchema }),
    jobStarted,
    '2.5',
  ),
  'transfer.restore': method(
    z.object({
      ...connection,
      ...nullableDatabase,
      filePath: z.string(),
      options: RestoreOptionsSchema,
      ...confirmationToken,
    }),
    z.union([jobStarted, ConfirmationRequiredSchema]),
    '2.5',
  ),
  'jobs.list': method(NoParams, z.array(JobInfoSchema), '2.5'),
  'jobs.cancel': method(z.object({ jobId: z.string() }), VoidResult, '2.5'),

  // Suite integration design §4.1 projects
  'projects.list': method(NoParams, z.array(ProjectSchema), '7.2'),
  'projects.get': method(z.object(project), ProjectSchema, '7.2'),
  'projects.detect': method(z.object({ rootPath: z.string() }), ProjectDetectionSchema, '7.2'),
  'projects.create': method(
    z.object({ rootPath: z.string(), name: z.string().min(1).optional() }),
    ProjectSchema,
    '7.2',
  ),
  'projects.update': method(z.object({ ...project, patch: ProjectPatchSchema }), ProjectSchema, '7.2'),
  'projects.remove': method(z.object(project), VoidResult, '7.2'),
  'projects.writeFile': method(z.object(project), ProjectSchema, '7.2'),
  'projects.link': method(ProjectLinkRefSchema, VoidResult, '7.2'),
  'projects.unlink': method(ProjectLinkRefSchema, VoidResult, '7.2'),
  'projects.resolve': method(
    z.object({ ...project, environmentKey: z.string() }),
    ResolvedEnvironmentSchema,
    '7.2',
  ),

  // Suite integration design §4.2 servers
  'servers.list': method(NoParams, z.array(ServerSchema), '7.2'),
  'servers.get': method(byId, ServerSchema, '7.2'),
  'servers.create': method(z.object({ draft: ServerDraftSchema }), ServerSchema, '7.2'),
  'servers.update': method(z.object({ id: z.string(), draft: ServerDraftSchema }), ServerSchema, '7.2'),
  'servers.remove': method(byId, VoidResult, '7.2'),
  'servers.test': method(byId, ServerTestResultSchema, '7.2'),

  // Theming design §5 themes. The core implements them in T3, so their impl is '9.3'.
  // Built-ins first (BUILTIN_THEME_IDS order), then custom themes by name.
  'themes.list': method(NoParams, z.array(ThemeSummarySchema), '9.3'),
  'themes.get': method(
    z.object({ id: ThemeIdSchema }),
    z.object({ theme: ResolvedThemeSchema, problems: z.array(ThemeProblemSchema) }),
    '9.3',
  ),
  // Reads only the chosen file and never writes anything; `pick` chooses among a .vsix's themes.
  'themes.import': method(
    z.object({ path: z.string().min(1), pick: z.number().int().nonnegative().optional() }),
    ThemeImportResultSchema,
    '9.3',
  ),
  // Rejects with THEME_EXISTS when the file exists and `overwrite` is false.
  'themes.save': method(
    z.object({
      theme: ThemeFileSchema,
      fileName: z.string().min(1).max(64),
      overwrite: z.boolean().default(false),
    }),
    ThemeSummarySchema,
    '9.3',
  ),
  'themes.remove': method(z.object({ id: CustomThemeIdSchema }), VoidResult, '9.3'),
  // The themes folder, created if missing; the renderer shows it in the OS file manager.
  'themes.reveal': method(NoParams, z.object({ path: z.string() }), '9.3'),

  // Suite principles and shell (WPs 11.x): the core implements egress.* in 11.2, safety.effectivePolicy in 11.3, and
  // timeline.*, notifications.* and app.openInEditor in 11.4.
  // beyond spec §9: shell.openInEditor's core side (§5.3), which runs the editor command (shell.editorCommand).
  'app.openInEditor': method(
    z.strictObject({
      path: z.string().min(1),
      line: z.number().int().min(1).optional(),
      column: z.number().int().min(1).optional(),
      projectId: z.string().optional(),
      remoteRoot: z.string().optional(),
    }),
    VoidResult,
    '11.4',
  ),
  // beyond spec §9: Settings → Network reads the ledger (§3.4), and Export writes it as JSON to a file the user chose.
  'egress.ledger': method(NoParams, z.array(LedgerEntrySchema), '11.2'),
  'egress.export': method(z.object({ filePath: z.string().min(1) }), exported, '11.2'),
  // beyond spec §9 (coordinator decision 2026-10-14): the effective policy of a Project environment or a bare tag.
  'safety.effectivePolicy': method(
    z.union([
      z.strictObject({ ...project, environmentKey: EnvironmentKeySchema }),
      z.strictObject({ tag: EnvironmentTagSchema }),
    ]),
    EffectiveSafetyPolicySchema,
    '11.3',
  ),
  // §6: newest first.
  'timeline.list': method(
    z.object({
      ...project,
      filter: TimelineFilterSchema.default({}),
      cursor: z.string().nullable().default(null),
      limit: z.number().int().min(1).max(TIMELINE_PAGE_MAX).default(100),
    }),
    TimelinePageSchema,
    '11.4',
  ),
  // beyond spec §6: filePath, since the renderer can't write files.
  'timeline.export': method(
    z.object({
      ...project,
      format: z.enum(['markdown', 'json']),
      filePath: z.string().min(1),
      filter: TimelineFilterSchema.default({}),
    }),
    exported,
    '11.4',
  ),
  // §7: newest first, at most NOTIFICATIONS_KEPT. markRead without ids marks them all.
  'notifications.list': method(NoParams, z.array(SuiteNotificationSchema), '11.4'),
  'notifications.markRead': method(z.object({ ids: z.array(z.string()).optional() }), VoidResult, '11.4'),

  // Database 1.x §6.2 sqlFiles: the core reads and writes the .sql files that back query tabs.
  'sqlFiles.read': method(z.object({ path: z.string().min(1) }), SqlFileReadSchema, '10.4'),
  // Writes only over the version `expect` names, atomically; text uses `\n` and gets `eol` and the encoding's BOM.
  'sqlFiles.write': method(
    z.object({
      path: z.string().min(1),
      text: z.string(),
      encoding: SqlFileEncodingSchema,
      eol: SqlFileEolSchema,
      expect: SqlFileExpectSchema,
    }),
    SqlFileWriteResultSchema,
    '10.4',
  ),
  // One entry per path, in order: the tabs' outside-change checks.
  'sqlFiles.stat': method(
    z.object({ paths: z.array(z.string().min(1)).max(SQL_FILE_STAT_MAX) }),
    z.array(SqlFileStatSchema),
    '10.4',
  ),
  // beyond §6.2 (ROB-89): Clear recent files. The core only touches files the user chose in main's open or save dialog
  // (or the OS opened); this forgets every one except `keep` (the window's file tabs), so they need the dialog again.
  'sqlFiles.forget': method(
    z.object({ keep: z.array(z.string().min(1)).max(SQL_FILE_FORGET_KEEP_MAX) }),
    VoidResult,
    '10.4',
  ),

  // WP 4.1 for WP 5.9: Visual EXPLAIN. Plan only unless `analyze: true` (query lens amendment 3), which runs the
  // statement through the gate like the editor; nothing remembers it. More than one statement rejects with
  // INVALID_INPUT and `data.reason: 'oneStatement'`.
  'explain.plan': method(
    z.object({
      ...connection,
      sessionKey: SessionKeySchema,
      database: z.string().nullable().optional(),
      sql: ExplainSqlSchema,
      analyze: z.boolean().optional(),
      // WP 5.17 (2.42.0): as query.run's. ANALYZE of AI text is a run of AI text.
      origin: RunOriginSchema.optional(),
      ...confirmationToken,
    }),
    z.union([z.object({ status: z.literal('done'), plan: ExplainPlanSchema }), ConfirmationRequiredSchema]),
    '5.9',
  ),
  // WP 5.9: writes a plan, or its flame graph, to a file the user chose in main's save dialog (INVALID_INPUT
  // `notChosen` otherwise), atomically. The core never logs `data`.
  'explain.export': method(ExplainExportSchema, VoidResult, '5.9'),
  // WP 5.8: writes an ER diagram as SVG, PNG or Mermaid text to a file the user chose in main's save dialog
  // (INVALID_INPUT `notChosen` otherwise), atomically. The core never logs `data`.
  'diagram.export': method(DiagramExportSchema, VoidResult, '5.8'),
  // WP 5.15: the points a chart of a complete result (or its sorted or filtered view) draws, reduced in the core to at
  // most CHART_POINTS_MAX. A chart the result can't draw is INVALID_INPUT, `data.reason` `incomplete`, `noSeries`,
  // `unknownColumn`, `notChartable`, `notNumeric`, `mixedAggregates` or `pieShape` (with `data.column` where one is
  // meant). Rows never cross to the renderer.
  'chart.data': method(z.object({ resultId: z.string(), chart: ChartSpecSchema }), ChartDataSchema, '5.15'),
  // WP 5.15: writes a chart as SVG or PNG to a file the user chose in main's save dialog (INVALID_INPUT `notChosen`
  // otherwise), atomically. The core never logs `data`.
  'chart.export': method(ChartExportSchema, VoidResult, '5.15'),
  // WP 4.1 for WP 5.10: the plan of the statement another session runs. The core takes its text from the process
  // list, splits it with sql-tools, refuses unless it is exactly one whole statement (INVALID_INPUT, `oneStatement`;
  // a truncated query text is refused the same way), and plans it with the driver's explainPlan. Never ANALYZE.
  // A session running nothing is INVALID_INPUT `nothingRunning`; one that has ended is NOT_FOUND `processGone`.
  'explain.running': method(
    z.object({ ...connection, processId: ProcessIdSchema }),
    z.object({ plan: ExplainPlanSchema }),
    '5.10',
  ),
  // WP 4.1 for WP 5.10: server activity (activity.ts). Lists are capped; `truncated` says the server had more.
  'activity.list': method(
    z.object({ ...connection, includeIdle: z.boolean().optional() }),
    ServerProcessListSchema,
    '5.10',
  ),
  'activity.locks': method(z.object(connection), ServerLockListSchema, '5.10'),
  // The core gates the driver's kill statement (Dialect.kill) under the `admin` safety origin; the confirmation names
  // the target session (`process`). It refuses an id it hasn't listed for the connection (INVALID_INPUT `notListed`),
  // one of the connection's own sessions (INVALID_INPUT `ownSession`), and a session that has ended or whose id now
  // belongs to another one (NOT_FOUND `processGone`). Cancelling a query is a write; ending a session is destructive
  // (reason `dataLoss`).
  'activity.kill': method(
    z.object({ ...connection, processId: ProcessIdSchema, mode: KillModeSchema, ...confirmationToken }),
    z.union([z.object({ status: z.literal('done') }), ConfirmationRequiredSchema]),
    '5.10',
  ),
  'activity.status': method(z.object(connection), ServerStatusSchema, '5.10'),
  'activity.variables': method(
    z.object({ ...connection, kind: z.enum(['variables', 'status']) }),
    z.array(ServerVariableSchema).max(SERVER_VARIABLES_MAX),
    '5.10',
  ),
  // WP 4.1 for WP 5.11: users and privileges (users.ts). Previews and history show `display` text, with passwords
  // masked. Apply runs under the `admin` safety origin. WP 5.11 (plan §2.3–§2.7): a `database` or `schema` object
  // scopes users.privileges to that container, the grants on it and on everything in it (on MySQL and MariaDB a
  // database also brings the global and wildcard-pattern grants that apply there); any other object, that object.
  // Each previewed statement names the index of its operation. The core classifies each operation itself (drops,
  // revokes, renames, new passwords and narrowing changes are destructive) and refuses, as INVALID_INPUT with
  // `data.reason`: `ownAccount` (it would lock the connection's own account out), `oneDatabase` (object and schema
  // grants in more than one Postgres database), `tooManyStatements`, `inProgress`. QUERY_ERROR carries `missingPrivilege`
  // (with `privilege`) or `hasDependents`.
  'users.list': method(z.object(connection), DbPrincipalListSchema, '5.11'),
  'users.privileges': method(
    z.object({ ...connection, principal: PrincipalRefSchema.optional(), object: ObjectRefSchema.optional() }),
    PrivilegeGrantListSchema,
    '5.11',
  ),
  'users.preview': method(
    z.object({ ...connection, operations: SecurityOperationsSchema }),
    z.object({
      statements: z.array(z.object({ display: z.string(), operation: z.number().int().nonnegative() })),
      warnings: z.array(z.string()),
      transactional: z.boolean(),
    }),
    '5.11',
  ),
  'users.apply': method(
    z.object({ ...connection, operations: SecurityOperationsSchema, ...confirmationToken }),
    z.union([
      z.object({ status: z.literal('done'), executed: z.number().int().nonnegative() }),
      ConfirmationRequiredSchema,
    ]),
    '5.11',
  ),
  // WP 4.1 for WP 5.12: schema diff (diff.ts). Apply runs under the `structure` safety origin.
  'diff.compare': method(
    z.object({ source: SchemaScopeSchema, target: SchemaScopeSchema, options: DiffOptionsSchema }),
    SchemaDiffSchema,
    '5.12',
  ),
  'diff.script': method(
    z.object({
      diffId: DiffIdSchema,
      selection: DiffSelectionSchema,
      format: z.enum(['sql', 'laravel']).optional(),
    }),
    z.object({
      text: z.string(),
      statements: z.array(z.string()),
      warnings: z.array(z.string()),
      destructiveItemIds: z.array(z.string()),
      transactional: z.boolean(),
    }),
    '5.12',
  ),
  'diff.apply': method(
    z.object({ diffId: DiffIdSchema, selection: DiffSelectionSchema, ...confirmationToken }),
    z.union([
      z.object({ status: z.literal('done'), executed: z.number().int().nonnegative() }),
      ConfirmationRequiredSchema,
    ]),
    '5.12',
  ),

  // WP 5.13: snippet files (snippets.ts). The core reads and writes only a path chosen in main's open or save
  // dialog with `grant` (INVALID_INPUT `notChosen`). readFile skips and counts the entries that don't fit, and
  // refuses text that isn't a snippet file (`invalidFile`, with `line` when known) or a file over
  // SNIPPET_FILE_MAX_BYTES (`tooLarge`). writeFile writes atomically, without ids or connections. The library
  // itself is the setting `snippets.library`.
  'snippets.readFile': method(z.object({ path: z.string().min(1) }), SnippetFileReadSchema, '5.13'),
  'snippets.writeFile': method(
    z.object({ path: z.string().min(1), snippets: SnippetFileEntryListSchema }),
    VoidResult,
    '5.13',
  ),

  // Run-code design §5 and §10.
  ...CODE_METHODS,
  // Local sites design §4.2 and §9.2.
  ...SITES_METHODS,
  // Review design §3.6: the shared accounts.* namespace, then the review applet's.
  ...ACCOUNTS_METHODS,
  ...REVIEW_METHODS,
  // Deploy applet design §3.8.
  ...DEPLOY_METHODS,
  // Monitor applet design §4.13 (WP 16.1).
  ...MONITOR_METHODS,
  // Capture and snapshot design §8.2 and §16.2: the shared capture.* and snapshots.* namespaces.
  ...CAPTURE_METHODS,
  ...SNAPSHOTS_METHODS,
  // WP 5.18 (2.39.0): the suite MCP server's switch, access, snippets and activity. The bridge's own methods are
  // MCP_BRIDGE_METHODS, which no window can call.
  ...MCP_METHODS,
  // WPs 5.16 and 5.17 (2.42.0): AI providers, each connection's opt-in, the context and completions.
  ...AI_METHODS,
  // WP 5.20 (2.47.0): settings and connection sync, its target, passphrase and review list.
  ...SYNC_METHODS,
  // WP 5.2 (2.48.0): the plugin manager.
  ...PLUGINS_METHODS,
} as const;

export type CoreMethodName = keyof typeof CORE_METHODS;

/** method name → { params, result } (spec 02 §1, "CoreMethods"). */
export type CoreMethods = {
  [M in CoreMethodName]: {
    params: ParamsOf<typeof CORE_METHODS, M>;
    result: ResultOf<typeof CORE_METHODS, M>;
  };
};

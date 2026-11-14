import { describe, expectTypeOf, it } from 'vitest';
import type { z } from 'zod';

import * as c from '../index';

// Every schema's output is exactly the spec's TypeScript type (spec 02 §2–§3, §5.9, §10): a schema that drops,
// adds or loosens a field fails `pnpm typecheck`. Recursive schemas (CellValue, TaggedValue, MenuModelItem) and the
// open EngineId are declared with their type, so they need no check here.
type Out<S extends z.ZodType> = z.output<S>;

describe('schemas match the spec types exactly', () => {
  it('values, errors and drivers', () => {
    expectTypeOf<Out<typeof c.CellKindSchema>>().toEqualTypeOf<c.CellKind>();
    expectTypeOf<Out<typeof c.ColumnMetaSchema>>().toEqualTypeOf<c.ColumnMeta>();
    expectTypeOf<Out<typeof c.RowRangeSchema>>().toEqualTypeOf<c.RowRange>();
    expectTypeOf<Out<typeof c.SuiteErrorCodeSchema>>().toEqualTypeOf<c.SuiteErrorCode>();
    expectTypeOf<(typeof c.SUITE_ERROR_CODES)[number]>().toEqualTypeOf<c.SuiteErrorCode>();
    expectTypeOf<Out<typeof c.SuiteErrorSchema>>().toEqualTypeOf<c.SuiteError>();
    expectTypeOf<Out<typeof c.ToolIdSchema>>().toEqualTypeOf<c.ToolId>();
    expectTypeOf<Out<typeof c.ToolNotFoundDataSchema>>().toEqualTypeOf<c.ToolNotFoundData>();
    expectTypeOf<Out<typeof c.ConnectionErrorDataSchema>>().toEqualTypeOf<c.ConnectionErrorData>();
    expectTypeOf<Out<typeof c.ObjectKindSchema>>().toEqualTypeOf<c.ObjectKind>();
    expectTypeOf<Out<typeof c.DriverCapabilitiesSchema>>().toEqualTypeOf<c.DriverCapabilities>();
    expectTypeOf<Out<typeof c.ConnectionFieldSpecSchema>>().toEqualTypeOf<c.ConnectionFieldSpec>();
    expectTypeOf<Out<typeof c.DriverInfoSchema>>().toEqualTypeOf<c.DriverInfo>();
  });

  it('schema objects and results', () => {
    expectTypeOf<Out<typeof c.ObjectRefSchema>>().toEqualTypeOf<c.ObjectRef>();
    expectTypeOf<Out<typeof c.SchemaInfoSchema>>().toEqualTypeOf<c.SchemaInfo>();
    expectTypeOf<Out<typeof c.SchemaNodeSchema>>().toEqualTypeOf<c.SchemaNode>();
    expectTypeOf<Out<typeof c.CompletionSchemaSchema>>().toEqualTypeOf<c.CompletionSchema>();
    expectTypeOf<Out<typeof c.ResultInfoSchema>>().toEqualTypeOf<c.ResultInfo>();
    expectTypeOf<Out<typeof c.QueryProgressSchema>>().toEqualTypeOf<c.QueryProgress>();
    expectTypeOf<Out<typeof c.EditableInfoSchema>>().toEqualTypeOf<c.EditableInfo>();
  });

  it('connections', () => {
    expectTypeOf<Out<typeof c.EnvironmentTagSchema>>().toEqualTypeOf<c.EnvironmentTag>();
    expectTypeOf<Out<typeof c.SafeModeLevelSchema>>().toEqualTypeOf<c.SafeModeLevel>();
    expectTypeOf<Out<typeof c.SecretKeySchema>>().toEqualTypeOf<c.SecretKey>();
    expectTypeOf<Out<typeof c.SecretPolicySchema>>().toEqualTypeOf<c.SecretPolicy>();
    expectTypeOf<Out<typeof c.SslConfigSchema>>().toEqualTypeOf<c.SslConfig>();
    expectTypeOf<Out<typeof c.SshAuthMethodSchema>>().toEqualTypeOf<c.SshAuthMethod>();
    expectTypeOf<Out<typeof c.SshHopSchema>>().toEqualTypeOf<c.SshHop>();
    expectTypeOf<Out<typeof c.SshConfigSchema>>().toEqualTypeOf<c.SshConfig>();
    expectTypeOf<Out<typeof c.ConnectionConfigSchema>>().toEqualTypeOf<c.ConnectionConfig>();
    // ConnectionDraft is an intersection type; `.branded` compares the flattened structure.
    expectTypeOf<Out<typeof c.ConnectionDraftSchema>>().branded.toEqualTypeOf<c.ConnectionDraft>();
    expectTypeOf<Out<typeof c.ConnectionGroupSchema>>().toEqualTypeOf<c.ConnectionGroup>();
    expectTypeOf<Out<typeof c.ConnectionStateSchema>>().toEqualTypeOf<c.ConnectionState>();
    expectTypeOf<Out<typeof c.ConnectionInfoSchema>>().toEqualTypeOf<c.ConnectionInfo>();
    expectTypeOf<Out<typeof c.TestStepSchema>>().toEqualTypeOf<c.TestStep>();
    expectTypeOf<Out<typeof c.TestResultSchema>>().toEqualTypeOf<c.TestResult>();
    expectTypeOf<Out<typeof c.KnownHostSchema>>().toEqualTypeOf<c.KnownHost>();
    expectTypeOf<Out<typeof c.SshConfigHostSchema>>().toEqualTypeOf<c.SshConfigHost>();
    expectTypeOf<Out<typeof c.ExternalSourceSchema>>().toEqualTypeOf<c.ExternalSource>();
    expectTypeOf<Out<typeof c.ExternalSourceStatusSchema>>().toEqualTypeOf<c.ExternalSourceStatus>();
    expectTypeOf<Out<typeof c.DetectedExternalSourceSchema>>().toEqualTypeOf<c.DetectedExternalSource>();
    expectTypeOf<Out<typeof c.ImportCandidateSchema>>().branded.toEqualTypeOf<c.ImportCandidate>();
    expectTypeOf<Out<typeof c.PreConnectCommandSchema>>().toEqualTypeOf<c.PreConnectCommand>();
    expectTypeOf<Out<typeof c.CloudToolStatusSchema>>().toEqualTypeOf<c.CloudToolStatus>();
    expectTypeOf<Out<typeof c.CloudFailureDataSchema>>().toEqualTypeOf<c.CloudFailureData>();
    expectTypeOf<Out<typeof c.KubeContextSchema>>().toEqualTypeOf<c.KubeContext>();
    expectTypeOf<Out<typeof c.KubeTargetSchema>>().toEqualTypeOf<c.KubeTarget>();
  });

  it('structure, filters and edits', () => {
    expectTypeOf<Out<typeof c.ColumnDefSchema>>().toEqualTypeOf<c.ColumnDef>();
    expectTypeOf<Out<typeof c.IndexDefSchema>>().toEqualTypeOf<c.IndexDef>();
    expectTypeOf<Out<typeof c.FkActionSchema>>().toEqualTypeOf<c.FkAction>();
    expectTypeOf<Out<typeof c.ForeignKeyDefSchema>>().toEqualTypeOf<c.ForeignKeyDef>();
    expectTypeOf<Out<typeof c.CheckDefSchema>>().toEqualTypeOf<c.CheckDef>();
    expectTypeOf<Out<typeof c.UniqueDefSchema>>().toEqualTypeOf<c.UniqueDef>();
    expectTypeOf<Out<typeof c.TriggerDefSchema>>().toEqualTypeOf<c.TriggerDef>();
    expectTypeOf<Out<typeof c.TableStructureSchema>>().toEqualTypeOf<c.TableStructure>();
    expectTypeOf<Out<typeof c.DataTypeSpecSchema>>().toEqualTypeOf<c.DataTypeSpec>();
    expectTypeOf<Out<typeof c.DefaultValueSchema>>().toEqualTypeOf<c.DefaultValue>();
    expectTypeOf<Out<typeof c.ColumnDefinitionSchema>>().toEqualTypeOf<c.ColumnDefinition>();
    expectTypeOf<Out<typeof c.IndexDefinitionSchema>>().toEqualTypeOf<c.IndexDefinition>();
    expectTypeOf<Out<typeof c.ForeignKeyDefinitionSchema>>().toEqualTypeOf<c.ForeignKeyDefinition>();
    expectTypeOf<Out<typeof c.TableDefinitionSchema>>().toEqualTypeOf<c.TableDefinition>();
    expectTypeOf<Out<typeof c.TableChangeSchema>>().toEqualTypeOf<c.TableChange>();
    expectTypeOf<Out<typeof c.StructureOperationSchema>>().toEqualTypeOf<c.StructureOperation>();
    expectTypeOf<Out<typeof c.FilterOperatorSchema>>().toEqualTypeOf<c.FilterOperator>();
    expectTypeOf<Out<typeof c.FilterConditionSchema>>().toEqualTypeOf<c.FilterCondition>();
    expectTypeOf<Out<typeof c.FilterGroupSchema>>().toEqualTypeOf<c.FilterGroup>();
    expectTypeOf<Out<typeof c.SortSpecSchema>>().toEqualTypeOf<c.SortSpec>();
    expectTypeOf<Out<typeof c.EditValueSchema>>().toEqualTypeOf<c.EditValue>();
    expectTypeOf<Out<typeof c.RowChangeSchema>>().toEqualTypeOf<c.RowChange>();
  });

  it('safety, history, workspace, prompts, console and sessions', () => {
    expectTypeOf<Out<typeof c.StatementKindSchema>>().toEqualTypeOf<c.StatementKind>();
    expectTypeOf<Out<typeof c.SafetyReasonSchema>>().toEqualTypeOf<c.SafetyReason>();
    expectTypeOf<Out<typeof c.ClassificationSchema>>().toEqualTypeOf<c.Classification>();
    expectTypeOf<Out<typeof c.SafetyOriginSchema>>().toEqualTypeOf<c.SafetyOrigin>();
    expectTypeOf<Out<typeof c.StatementSummarySchema>>().toEqualTypeOf<c.StatementSummary>();
    expectTypeOf<Out<typeof c.ConfirmationRequiredSchema>>().toEqualTypeOf<c.ConfirmationRequired>();
    expectTypeOf<Out<typeof c.HistoryEntrySchema>>().toEqualTypeOf<c.HistoryEntry>();
    expectTypeOf<Out<typeof c.HistoryQuerySchema>>().toEqualTypeOf<c.HistoryQuery>();
    expectTypeOf<Out<typeof c.SavedQuerySchema>>().toEqualTypeOf<c.SavedQuery>();
    expectTypeOf<Out<typeof c.SavedQueryFolderSchema>>().toEqualTypeOf<c.SavedQueryFolder>();
    expectTypeOf<Out<typeof c.TabStateSchema>>().toEqualTypeOf<c.TabState>();
    expectTypeOf<Out<typeof c.ConnectionTabsSchema>>().toEqualTypeOf<c.ConnectionTabs>();
    expectTypeOf<Out<typeof c.PanelLayoutSchema>>().toEqualTypeOf<c.PanelLayout>();
    expectTypeOf<Out<typeof c.DatabaseWorkspaceSchema>>().toEqualTypeOf<c.DatabaseWorkspace>();
    expectTypeOf<Out<typeof c.AppletWorkspaceSchema>>().toEqualTypeOf<c.AppletWorkspace>();
    expectTypeOf<Out<typeof c.WorkspaceStateSchema>>().toEqualTypeOf<c.WorkspaceState>();
    expectTypeOf<Out<typeof c.DraftSchema>>().toEqualTypeOf<c.Draft>();
    expectTypeOf<Out<typeof c.PromptRequestSchema>>().toEqualTypeOf<c.PromptRequest>();
    expectTypeOf<Out<typeof c.PromptResponseSchema>>().toEqualTypeOf<c.PromptResponse>();
    expectTypeOf<Out<typeof c.ConsoleEntrySchema>>().toEqualTypeOf<c.ConsoleEntry>();
    expectTypeOf<Out<typeof c.SessionKeySchema>>().toEqualTypeOf<c.SessionKey>();
    expectTypeOf<Out<typeof c.SessionStateSchema>>().toEqualTypeOf<c.SessionState>();
  });

  it('projects', () => {
    expectTypeOf<Out<typeof c.ProjectEnvironmentSchema>>().toEqualTypeOf<c.ProjectEnvironment>();
    expectTypeOf<Out<typeof c.ProjectFactsSchema>>().toEqualTypeOf<c.ProjectFacts>();
    expectTypeOf<Out<typeof c.ProjectDetectionSchema>>().toEqualTypeOf<c.ProjectDetection>();
    expectTypeOf<Out<typeof c.ProjectFileStateSchema>>().toEqualTypeOf<c.ProjectFileState>();
    expectTypeOf<Out<typeof c.ProjectSchema>>().toEqualTypeOf<c.Project>();
    expectTypeOf<Out<typeof c.ProjectPatchSchema>>().toEqualTypeOf<c.ProjectPatch>();
    expectTypeOf<Out<typeof c.ProjectFileSchema>>().toEqualTypeOf<c.ProjectFile>();
    expectTypeOf<Out<typeof c.ProjectLinkRefSchema>>().toEqualTypeOf<c.ProjectLinkRef>();
    expectTypeOf<Out<typeof c.ResolvedLinkSchema>>().toEqualTypeOf<c.ResolvedLink>();
    expectTypeOf<Out<typeof c.ResolvedEnvironmentSchema>>().toEqualTypeOf<c.ResolvedEnvironment>();
    expectTypeOf<Out<typeof c.ActiveProjectSchema>>().toEqualTypeOf<c.ActiveProject>();
  });

  it('protection (suite principles §4)', () => {
    expectTypeOf<Out<typeof c.RiskClassSchema>>().toEqualTypeOf<c.RiskClass>();
    expectTypeOf<(typeof c.RISK_CLASSES)[number]>().toEqualTypeOf<c.RiskClass>();
    expectTypeOf<Out<typeof c.RungSchema>>().toEqualTypeOf<c.Rung>();
    expectTypeOf<(typeof c.RUNGS)[number]>().toEqualTypeOf<c.Rung>();
    expectTypeOf<Out<typeof c.EnvironmentPolicySchema>>().toEqualTypeOf<c.EnvironmentPolicy>();
    expectTypeOf<Out<typeof c.SafetyLadderSchema>>().toEqualTypeOf<c.SafetyLadder>();
    expectTypeOf<Out<typeof c.SafetyFloorSchema>>().toEqualTypeOf<c.SafetyFloor>();
    expectTypeOf<Out<typeof c.ProjectSafetySchema>>().toEqualTypeOf<c.ProjectSafety>();
    expectTypeOf<Out<typeof c.RungSourceSchema>>().toEqualTypeOf<c.RungSource>();
    expectTypeOf<Out<typeof c.EffectiveSafetyPolicySchema>>().toEqualTypeOf<c.EffectiveSafetyPolicy>();
    expectTypeOf<Out<typeof c.ApprovalContextSchema>>().toEqualTypeOf<c.ApprovalContext>();
    expectTypeOf<Out<typeof c.ApprovalRequestSchema>>().toEqualTypeOf<c.ApprovalRequest>();
    expectTypeOf<Out<typeof c.PreviewRegistrationSchema>>().toEqualTypeOf<c.PreviewRegistration>();
    expectTypeOf<Out<typeof c.PreviewRequiredDataSchema>>().toEqualTypeOf<c.PreviewRequiredData>();
  });

  it('egress (suite principles §3)', () => {
    expectTypeOf<Out<typeof c.EgressProtocolSchema>>().toEqualTypeOf<c.EgressProtocol>();
    expectTypeOf<(typeof c.EGRESS_PROTOCOLS)[number]>().toEqualTypeOf<c.EgressProtocol>();
    expectTypeOf<Out<typeof c.EgressSourceSchema>>().toEqualTypeOf<c.EgressSource>();
    expectTypeOf<Out<typeof c.EgressPurposeSchema>>().toEqualTypeOf<c.EgressPurpose>();
    expectTypeOf<Out<typeof c.LedgerEntrySchema>>().toEqualTypeOf<c.LedgerEntry>();
    expectTypeOf<Out<typeof c.EgressDeniedDataSchema>>().toEqualTypeOf<c.EgressDeniedData>();
  });

  it('timeline and notifications (suite principles §6, §7)', () => {
    expectTypeOf<Out<typeof c.TimelineKindSchema>>().toEqualTypeOf<c.TimelineKind>();
    expectTypeOf<(typeof c.TIMELINE_KINDS)[number]>().toEqualTypeOf<c.TimelineKind>();
    expectTypeOf<Out<typeof c.TimelineOutcomeSchema>>().toEqualTypeOf<c.TimelineOutcome>();
    expectTypeOf<(typeof c.TIMELINE_OUTCOMES)[number]>().toEqualTypeOf<c.TimelineOutcome>();
    expectTypeOf<Out<typeof c.TimelineActorSchema>>().toEqualTypeOf<c.TimelineActor>();
    expectTypeOf<Out<typeof c.TimelineEventSchema>>().toEqualTypeOf<c.TimelineEvent>();
    expectTypeOf<Out<typeof c.TimelineFilterSchema>>().toEqualTypeOf<c.TimelineFilter>();
    expectTypeOf<Out<typeof c.TimelinePageSchema>>().toEqualTypeOf<c.TimelinePage>();
    expectTypeOf<Out<typeof c.TimelineRetentionSchema>>().toEqualTypeOf<c.TimelineRetention>();
    expectTypeOf<Out<typeof c.SuiteNotificationSchema>>().toEqualTypeOf<c.SuiteNotification>();
  });

  it('servers', () => {
    expectTypeOf<Out<typeof c.ServerSchema>>().toEqualTypeOf<c.Server>();
    expectTypeOf<Out<typeof c.ServerDraftSchema>>().branded.toEqualTypeOf<c.ServerDraft>();
    expectTypeOf<Out<typeof c.ServerSecretKeySchema>>().toEqualTypeOf<c.ServerSecretKey>();
    expectTypeOf<Out<typeof c.ServerTestResultSchema>>().toEqualTypeOf<c.ServerTestResult>();
    expectTypeOf<Out<typeof c.ServerUseSchema>>().toEqualTypeOf<c.ServerUse>();
  });

  it('themes', () => {
    expectTypeOf<Out<typeof c.ColorSchema>>().toEqualTypeOf<c.Color>();
    expectTypeOf<Out<typeof c.CustomThemeIdSchema>>().toEqualTypeOf<`custom:${string}`>();
    expectTypeOf<c.ThemeId>().toEqualTypeOf<c.BuiltinThemeId | `custom:${string}`>();
    // Retired ids are input only: they parse, but never come out.
    expectTypeOf<'light'>().not.toExtend<c.ThemeId>();
    expectTypeOf<'dark'>().not.toExtend<c.ThemeId>();
    expectTypeOf<'light'>().toExtend<z.input<typeof c.ThemeIdSchema>>();
    expectTypeOf<c.RetiredThemeId>().toEqualTypeOf<'light' | 'dark'>();
    expectTypeOf<(typeof c.RETIRED_THEME_IDS)[c.RetiredThemeId]>().toExtend<c.BuiltinThemeId>();
    expectTypeOf<Out<typeof c.ThemeKindSchema>>().toEqualTypeOf<c.ThemeKind>();
    expectTypeOf<Out<typeof c.ThemeSchema>>().toEqualTypeOf<c.Theme>();
    expectTypeOf<Out<typeof c.ResolvedThemeSchema>>().toEqualTypeOf<c.ResolvedTheme>();
    expectTypeOf<Out<typeof c.ThemeFileSchema>>().toEqualTypeOf<c.ThemeFile>();
    expectTypeOf<Out<typeof c.ThemeProblemCodeSchema>>().toEqualTypeOf<c.ThemeProblemCode>();
    expectTypeOf<Out<typeof c.ThemeProblemSchema>>().toEqualTypeOf<c.ThemeProblem>();
    expectTypeOf<Out<typeof c.ThemeSummarySchema>>().toEqualTypeOf<c.ThemeSummary>();
    expectTypeOf<Out<typeof c.ThemeImportResultSchema>>().toEqualTypeOf<c.ThemeImportResult>();
    expectTypeOf<Out<typeof c.ThemeExistsDataSchema>>().toEqualTypeOf<c.ThemeExistsData>();
    expectTypeOf<Out<typeof c.ThemeInvalidDataSchema>>().toEqualTypeOf<c.ThemeInvalidData>();
    expectTypeOf<c.LadderRung>().toEqualTypeOf<
      | 'frame'
      | 'surface-1'
      | 'surface-2'
      | 'surface-3'
      | 'line'
      | 'line-strong'
      | 'line-faint'
      | 'text'
      | 'text-2'
      | 'text-3'
      | 'accent'
      | 'accent-soft'
      | 'accent-ring'
      | 'primary'
      | 'primary-foreground'
      | 'selection-bar'
    >();
    expectTypeOf<(typeof c.THEME_LADDER)[c.LadderRung]>().toExtend<c.UiToken>();
  });

  it('transfer and the UI types', () => {
    expectTypeOf<Out<typeof c.JobKindSchema>>().toEqualTypeOf<c.JobKind>();
    expectTypeOf<Out<typeof c.JobInfoSchema>>().toEqualTypeOf<c.JobInfo>();
    expectTypeOf<Out<typeof c.ExportFormatSchema>>().toEqualTypeOf<c.ExportFormat>();
    expectTypeOf<Out<typeof c.ExportSourceSchema>>().toEqualTypeOf<c.ExportSource>();
    expectTypeOf<Out<typeof c.ExportOptionsSchema>>().toEqualTypeOf<c.ExportOptions>();
    expectTypeOf<Out<typeof c.CsvImportOptionsSchema>>().toEqualTypeOf<c.CsvImportOptions>();
    expectTypeOf<Out<typeof c.CsvPreviewSchema>>().toEqualTypeOf<c.CsvPreview>();
    expectTypeOf<Out<typeof c.ImportTargetSchema>>().toEqualTypeOf<c.ImportTarget>();
    expectTypeOf<Out<typeof c.ToolStatusSchema>>().toEqualTypeOf<c.ToolStatus>();
    expectTypeOf<Out<typeof c.BackupOptionsSchema>>().toEqualTypeOf<c.BackupOptions>();
    expectTypeOf<Out<typeof c.RestoreOptionsSchema>>().toEqualTypeOf<c.RestoreOptions>();
    expectTypeOf<Out<typeof c.KeybindingSpecSchema>>().toEqualTypeOf<c.KeybindingSpec>();
    expectTypeOf<Out<typeof c.MenuIdSchema>>().toEqualTypeOf<c.MenuId>();
    expectTypeOf<Out<typeof c.OpenRequestSourceSchema>>().toEqualTypeOf<c.OpenRequestSource>();
    expectTypeOf<Out<typeof c.OpenRequestSchema>>().toEqualTypeOf<c.OpenRequest>();
    expectTypeOf<Out<typeof c.MenuModelSchema>>().toEqualTypeOf<c.MenuModel>();
  });

  it('SQL files and app.info (database 1.x §6.2)', () => {
    expectTypeOf<Out<typeof c.SqlFileEncodingSchema>>().toEqualTypeOf<c.SqlFileEncoding>();
    expectTypeOf<Out<typeof c.SqlFileEolSchema>>().toEqualTypeOf<c.SqlFileEol>();
    expectTypeOf<Out<typeof c.SqlFileVersionSchema>>().toEqualTypeOf<c.SqlFileVersion>();
    expectTypeOf<(typeof c.SQL_FILE_INVALID_REASONS)[number]>().toEqualTypeOf<c.SqlFileInvalidReason>();
    expectTypeOf<Out<typeof c.SqlFileInvalidDataSchema>>().toEqualTypeOf<c.SqlFileInvalidData>();
    // Intersection types; `.branded` compares the flattened structure.
    expectTypeOf<Out<typeof c.SqlFileReadSchema>>().branded.toEqualTypeOf<c.SqlFileRead>();
    expectTypeOf<Out<typeof c.SqlFileExpectSchema>>().toEqualTypeOf<c.SqlFileExpect>();
    expectTypeOf<Out<typeof c.SqlFileWriteResultSchema>>().branded.toEqualTypeOf<c.SqlFileWriteResult>();
    expectTypeOf<Out<typeof c.SqlFileStatSchema>>().branded.toEqualTypeOf<c.SqlFileStat>();
    expectTypeOf<c.CoreMethods['sqlFiles.stat']['result']>().branded.toEqualTypeOf<c.SqlFileStat[]>();
    expectTypeOf<c.CoreMethods['app.info']['result']['homeDir']>().toEqualTypeOf<string>();
  });

  it('snippets (WP 5.13)', () => {
    expectTypeOf<Out<typeof c.SnippetFileEntrySchema>>().toEqualTypeOf<c.SnippetFileEntry>();
    expectTypeOf<Out<typeof c.SnippetSchema>>().toEqualTypeOf<c.Snippet>();
    expectTypeOf<Out<typeof c.SnippetFileSchema>>().toEqualTypeOf<c.SnippetFile>();
    expectTypeOf<c.Settings['snippets.library']>().toEqualTypeOf<c.Snippet[]>();
    expectTypeOf<
      (typeof c.SNIPPET_FILE_INVALID_REASONS)[number]
    >().toEqualTypeOf<c.SnippetFileInvalidReason>();
    expectTypeOf<c.CoreMethods['snippets.readFile']['result']>().toEqualTypeOf<c.SnippetFileRead>();
  });

  it('the open dialog takes a default folder (database 1.x §6.2, 02 §10)', () => {
    expectTypeOf<Parameters<c.PreloadApi['dialogs']['openFile']>[0]>().toEqualTypeOf<{
      title?: string;
      defaultPath?: string;
      filters?: { name: string; extensions: string[] }[];
      multiple?: boolean;
      grant?: boolean | 'import' | 'database' | 'key' | 'plugin';
    }>();
  });

  it('each dialog grants for one use or for a saved path (ROB-99, ROB-121)', () => {
    // WP 5.2 (2.48.0): `plugin`, a .suitedriver file to install.
    expectTypeOf<c.OpenFileGrant>().toEqualTypeOf<'import' | 'database' | 'key' | 'plugin'>();
    expectTypeOf<c.SaveFileGrant>().toEqualTypeOf<'database'>();
    // WP 5.20 (2.47.0): `sync`, a sync target.
    expectTypeOf<c.OpenDirectoryGrant>().toEqualTypeOf<'project' | 'sync'>();
    expectTypeOf<Parameters<c.PreloadApi['dialogs']['saveFile']>[0]>().toEqualTypeOf<{
      title?: string;
      defaultPath?: string;
      filters?: { name: string; extensions: string[] }[];
      grant?: boolean | 'database';
    }>();
    expectTypeOf<Parameters<c.PreloadApi['dialogs']['openDirectory']>[0]>().toEqualTypeOf<{
      title?: string;
      grant?: boolean | 'project' | 'sync';
    }>();
  });

  it('the code applet (run-code design §3–§5)', () => {
    expectTypeOf<Out<typeof c.CodeTraceFrameSchema>>().toEqualTypeOf<c.CodeTraceFrame>();
    expectTypeOf<Out<typeof c.CodeStatusCodeSchema>>().toEqualTypeOf<c.CodeStatusCode>();
    expectTypeOf<Out<typeof c.CodeRunOutcomeSchema>>().toEqualTypeOf<c.CodeRunOutcome>();
    expectTypeOf<Out<typeof c.CodeRunEventSchema>>().toEqualTypeOf<c.CodeRunEvent>();
    expectTypeOf<Out<typeof c.CodeScratchpadSchema>>().toEqualTypeOf<c.CodeScratchpad>();
    expectTypeOf<Out<typeof c.CodeScratchpadDraftSchema>>().toEqualTypeOf<c.CodeScratchpadDraft>();
    expectTypeOf<Out<typeof c.CodeScratchpadPatchSchema>>().toEqualTypeOf<c.CodeScratchpadPatch>();
    expectTypeOf<Out<typeof c.CodeSharedScratchpadSchema>>().toEqualTypeOf<c.CodeSharedScratchpad>();
    expectTypeOf<Out<typeof c.CodeScratchpadListSchema>>().toEqualTypeOf<c.CodeScratchpadList>();
    expectTypeOf<Out<typeof c.CodeTargetKindSchema>>().toEqualTypeOf<c.CodeTargetKind>();
    expectTypeOf<Out<typeof c.CodeEnvironmentSettingsSchema>>().toEqualTypeOf<c.CodeEnvironmentSettings>();
    expectTypeOf<Out<typeof c.CodeProjectSectionSchema>>().toEqualTypeOf<c.CodeProjectSection>();
    expectTypeOf<Out<typeof c.CodeRunTargetSchema>>().toEqualTypeOf<c.CodeRunTarget>();
    expectTypeOf<Out<typeof c.CodeEnvironmentProblemSchema>>().toEqualTypeOf<c.CodeEnvironmentProblem>();
    expectTypeOf<Out<typeof c.CodeEnvironmentInfoSchema>>().toEqualTypeOf<c.CodeEnvironmentInfo>();
  });

  it('the query lens, graded safety and run history (query-lens design §7)', () => {
    expectTypeOf<Out<typeof c.CodeRunLevelSchema>>().toEqualTypeOf<c.CodeRunLevel>();
    expectTypeOf<(typeof c.CODE_RUN_LEVELS)[number]>().toEqualTypeOf<c.CodeRunLevel>();
    expectTypeOf<Out<typeof c.CodeRecordedLevelSchema>>().toEqualTypeOf<c.CodeRecordedLevel>();
    expectTypeOf<Out<typeof c.CodeScratchpadRefSchema>>().toEqualTypeOf<c.CodeScratchpadRef>();
    expectTypeOf<Out<typeof c.CodeWriteSchema>>().toEqualTypeOf<c.CodeWrite>();
    expectTypeOf<Out<typeof c.CodeBindingSchema>>().toEqualTypeOf<c.CodeBinding>();
    expectTypeOf<Out<typeof c.CodeFailedQuerySchema>>().toEqualTypeOf<c.CodeFailedQuery>();
    expectTypeOf<Out<typeof c.CodeLintRuleSchema>>().toEqualTypeOf<c.CodeLintRule>();
    expectTypeOf<Out<typeof c.CodeLintFindingSchema>>().toEqualTypeOf<c.CodeLintFinding>();
    expectTypeOf<Out<typeof c.CodeInlineReasonSchema>>().toEqualTypeOf<c.CodeInlineReason>();
    expectTypeOf<Out<typeof c.CodeInlineResultSchema>>().toEqualTypeOf<c.CodeInlineResult>();
    expectTypeOf<Out<typeof c.CodeRunSummarySchema>>().toEqualTypeOf<c.CodeRunSummary>();
    expectTypeOf<Out<typeof c.CodeRunRecordSchema>>().toEqualTypeOf<c.CodeRunRecord>();
    expectTypeOf<Out<typeof c.CodeTimelineDataSchema>>().toEqualTypeOf<c.CodeTimelineData>();
  });

  it('the sites applet (local sites design §4.2, §9.2–§9.3)', () => {
    expectTypeOf<Out<typeof c.SiteKindSchema>>().toEqualTypeOf<c.SiteKind>();
    expectTypeOf<Out<typeof c.ProcessStateSchema>>().toEqualTypeOf<c.ProcessState>();
    expectTypeOf<Out<typeof c.SiteStateSchema>>().toEqualTypeOf<c.SiteState>();
    expectTypeOf<Out<typeof c.SiteProblemSchema>>().toEqualTypeOf<c.SiteProblem>();
    expectTypeOf<Out<typeof c.RuntimeWrapperSchema>>().toEqualTypeOf<c.RuntimeWrapper>();
    expectTypeOf<Out<typeof c.PackageManagerSchema>>().toEqualTypeOf<c.PackageManager>();
    expectTypeOf<Out<typeof c.PhpRuntimeSchema>>().toEqualTypeOf<c.PhpRuntime>();
    expectTypeOf<Out<typeof c.NodeRuntimeSchema>>().toEqualTypeOf<c.NodeRuntime>();
    expectTypeOf<Out<typeof c.SiteProcessSchema>>().toEqualTypeOf<c.SiteProcess>();
    expectTypeOf<Out<typeof c.SiteProcessRuntimeSchema>>().toEqualTypeOf<c.SiteProcessRuntime>();
    expectTypeOf<Out<typeof c.SiteRuntimeSchema>>().toEqualTypeOf<c.SiteRuntime>();
    expectTypeOf<Out<typeof c.SiteBranchRunSchema>>().toEqualTypeOf<c.SiteBranchRun>();
    expectTypeOf<Out<typeof c.SiteBranchSchema>>().toEqualTypeOf<c.SiteBranch>();
    expectTypeOf<Out<typeof c.SiteSchema>>().toEqualTypeOf<c.Site>();
    expectTypeOf<Out<typeof c.SiteDetectionSchema>>().toEqualTypeOf<c.SiteDetection>();
    expectTypeOf<Out<typeof c.SiteCheckSchema>>().toEqualTypeOf<c.SiteCheck>();
    expectTypeOf<Out<typeof c.SitesReasonSchema>>().toEqualTypeOf<c.SitesReason>();
    expectTypeOf<Out<typeof c.SiteLogLineSchema>>().toEqualTypeOf<c.SiteLogLine>();
    expectTypeOf<Out<typeof c.SiteLogPageSchema>>().toEqualTypeOf<c.SiteLogPage>();
    expectTypeOf<Out<typeof c.BranchPullRequestSchema>>().toEqualTypeOf<c.BranchPullRequest>();
    expectTypeOf<Out<typeof c.BranchDatabaseModeSchema>>().toEqualTypeOf<c.BranchDatabaseMode>();
    expectTypeOf<Out<typeof c.BranchPlanRequestSchema>>().toEqualTypeOf<c.BranchPlanRequest>();
    expectTypeOf<Out<typeof c.BranchPlanStepSchema>>().toEqualTypeOf<c.BranchPlanStep>();
    expectTypeOf<Out<typeof c.BranchPlanSchema>>().toEqualTypeOf<c.BranchPlan>();
    expectTypeOf<Out<typeof c.BranchStepStateSchema>>().toEqualTypeOf<c.BranchStepState>();
    expectTypeOf<Out<typeof c.BranchRunOutcomeSchema>>().toEqualTypeOf<c.BranchRunOutcome>();
  });

  it('accounts and the review applet (review design §3.3–§3.6)', () => {
    expectTypeOf<Out<typeof c.AccountKindSchema>>().toEqualTypeOf<c.AccountKind>();
    expectTypeOf<Out<typeof c.AccountAuthSchema>>().toEqualTypeOf<c.AccountAuth>();
    expectTypeOf<Out<typeof c.AccountSchema>>().toEqualTypeOf<c.Account>();
    expectTypeOf<Out<typeof c.DeviceFlowSchema>>().toEqualTypeOf<c.DeviceFlow>();
    expectTypeOf<Out<typeof c.SignInStateSchema>>().toEqualTypeOf<c.SignInState>();
    expectTypeOf<Out<typeof c.AccountChangeReasonSchema>>().toEqualTypeOf<c.AccountChangeReason>();
    expectTypeOf<Out<typeof c.AccountAuthFailedDataSchema>>().toEqualTypeOf<c.AccountAuthFailedData>();
    expectTypeOf<Out<typeof c.AccountRequiredDataSchema>>().toEqualTypeOf<c.AccountRequiredData>();
    expectTypeOf<Out<typeof c.RemoteForbiddenDataSchema>>().toEqualTypeOf<c.RemoteForbiddenData>();
    expectTypeOf<Out<typeof c.RateLimitedDataSchema>>().toEqualTypeOf<c.RateLimitedData>();
    expectTypeOf<Out<typeof c.RepoRefSchema>>().toEqualTypeOf<c.RepoRef>();
    expectTypeOf<Out<typeof c.GateModeSchema>>().toEqualTypeOf<c.GateMode>();
    expectTypeOf<Out<typeof c.ReviewSectionSchema>>().toEqualTypeOf<c.ReviewSection>();
    expectTypeOf<Out<typeof c.ReviewChecklistStepSchema>>().toEqualTypeOf<c.ReviewChecklistStep>();
    expectTypeOf<Out<typeof c.ReviewChecklistSchema>>().toEqualTypeOf<c.ReviewChecklist>();
    expectTypeOf<Out<typeof c.StepResultSchema>>().toEqualTypeOf<c.StepResult>();
    expectTypeOf<Out<typeof c.VerdictSchema>>().toEqualTypeOf<c.Verdict>();
    expectTypeOf<Out<typeof c.ReviewSessionStateSchema>>().toEqualTypeOf<c.ReviewSessionState>();
    expectTypeOf<Out<typeof c.ReviewTargetSchema>>().toEqualTypeOf<c.ReviewTarget>();
    expectTypeOf<Out<typeof c.ChecklistChoiceSchema>>().toEqualTypeOf<c.ChecklistChoice>();
    expectTypeOf<Out<typeof c.ReviewEnvironmentSchema>>().toEqualTypeOf<c.ReviewEnvironment>();
    expectTypeOf<Out<typeof c.SessionChecklistSchema>>().toEqualTypeOf<c.SessionChecklist>();
    expectTypeOf<Out<typeof c.ReviewStepSchema>>().toEqualTypeOf<c.ReviewStep>();
    expectTypeOf<Out<typeof c.StepCountsSchema>>().toEqualTypeOf<c.StepCounts>();
    expectTypeOf<Out<typeof c.ReviewSubmissionSchema>>().toEqualTypeOf<c.ReviewSubmission>();
    expectTypeOf<Out<typeof c.ReviewSessionSchema>>().toEqualTypeOf<c.ReviewSession>();
    expectTypeOf<Out<typeof c.ReviewSessionSummarySchema>>().toEqualTypeOf<c.ReviewSessionSummary>();
    expectTypeOf<Out<typeof c.PullFilterSchema>>().toEqualTypeOf<c.PullFilter>();
    expectTypeOf<Out<typeof c.PullSummarySchema>>().toEqualTypeOf<c.PullSummary>();
    expectTypeOf<Out<typeof c.PullDetailSchema>>().toEqualTypeOf<c.PullDetail>();
    expectTypeOf<Out<typeof c.BaseChecklistsSchema>>().toEqualTypeOf<c.BaseChecklists>();
    expectTypeOf<Out<typeof c.SubmitWarningSchema>>().toEqualTypeOf<c.SubmitWarning>();
    expectTypeOf<Out<typeof c.SubmitRecordSchema>>().toEqualTypeOf<c.SubmitRecord>();
    expectTypeOf<Out<typeof c.SubmitPreviewSchema>>().toEqualTypeOf<c.SubmitPreview>();
    expectTypeOf<
      Out<typeof c.SignOffPreviewRequiredDataSchema>
    >().toEqualTypeOf<c.SignOffPreviewRequiredData>();
    expectTypeOf<Out<typeof c.ReviewStaleDataSchema>>().toEqualTypeOf<c.ReviewStaleData>();
    expectTypeOf<Out<typeof c.ReviewSignOffDataSchema>>().toEqualTypeOf<c.ReviewSignOffData>();
    // Review Phase 2 plan §6.
    expectTypeOf<Out<typeof c.ComparisonStatusSchema>>().toEqualTypeOf<c.ComparisonStatus>();
    expectTypeOf<Out<typeof c.SessionComparisonSchema>>().toEqualTypeOf<c.SessionComparison>();
    expectTypeOf<Out<typeof c.WithdrawPreviewSchema>>().toEqualTypeOf<c.WithdrawPreview>();
    expectTypeOf<Out<typeof c.WithdrawRecordSchema>>().toEqualTypeOf<c.WithdrawRecord>();
    expectTypeOf<Out<typeof c.PullToTestSchema>>().toEqualTypeOf<c.PullToTest>();
    expectTypeOf<Out<typeof c.PullsToTestSchema>>().toEqualTypeOf<c.PullsToTest>();
    expectTypeOf<Out<typeof c.ReviewEvidenceSchema>>().toEqualTypeOf<c.ReviewEvidence>();
    expectTypeOf<Out<typeof c.EvidenceExportSchema>>().toEqualTypeOf<c.EvidenceExport>();
    expectTypeOf<Out<typeof c.PreflightWarningSchema>>().toEqualTypeOf<c.PreflightWarning>();
    expectTypeOf<Out<typeof c.PullPreflightSchema>>().toEqualTypeOf<c.PullPreflight>();
    expectTypeOf<Out<typeof c.ApprovalReasonSchema>>().toEqualTypeOf<c.ApprovalReason>();
    expectTypeOf<Out<typeof c.ApprovalStatusSchema>>().toEqualTypeOf<c.ApprovalStatus>();
  });

  it('the deploy applet (deploy applet design §3.2–§3.9)', () => {
    expectTypeOf<Out<typeof c.DeployStrategySchema>>().toEqualTypeOf<c.DeployStrategy>();
    expectTypeOf<Out<typeof c.DeployMigratePreviewSchema>>().toEqualTypeOf<c.DeployMigratePreview>();
    expectTypeOf<Out<typeof c.DeployMigrateSchema>>().toEqualTypeOf<c.DeployMigrate>();
    expectTypeOf<Out<typeof c.DeployHealthCheckSchema>>().toEqualTypeOf<c.DeployHealthCheck>();
    expectTypeOf<Out<typeof c.DeployOverridesSchema>>().toEqualTypeOf<c.DeployOverrides>();
    expectTypeOf<Out<typeof c.DeployRecipeSchema>>().toEqualTypeOf<c.DeployRecipe>();
    expectTypeOf<
      Out<typeof c.DeployEnvironmentSettingsSchema>
    >().toEqualTypeOf<c.DeployEnvironmentSettings>();
    expectTypeOf<Out<typeof c.DeployProjectSectionSchema>>().toEqualTypeOf<c.DeployProjectSection>();
    expectTypeOf<Out<typeof c.DeployRunKindSchema>>().toEqualTypeOf<c.DeployRunKind>();
    expectTypeOf<Out<typeof c.DeployRunStateSchema>>().toEqualTypeOf<c.DeployRunState>();
    expectTypeOf<Out<typeof c.DeployStageSchema>>().toEqualTypeOf<c.DeployStage>();
    expectTypeOf<Out<typeof c.DeployStepStateSchema>>().toEqualTypeOf<c.DeployStepState>();
    expectTypeOf<Out<typeof c.DeployStepSchema>>().toEqualTypeOf<c.DeployStep>();
    expectTypeOf<Out<typeof c.DeployCommitSchema>>().toEqualTypeOf<c.DeployCommit>();
    expectTypeOf<Out<typeof c.DeployMigrationsStatusSchema>>().toEqualTypeOf<c.DeployMigrationsStatus>();
    expectTypeOf<Out<typeof c.DeployBindingSchema>>().toEqualTypeOf<c.DeployBinding>();
    expectTypeOf<Out<typeof c.DeployStatementSchema>>().toEqualTypeOf<c.DeployStatement>();
    expectTypeOf<Out<typeof c.DeployMigrationsSchema>>().toEqualTypeOf<c.DeployMigrations>();
    expectTypeOf<Out<typeof c.DeployWarningSchema>>().toEqualTypeOf<c.DeployWarning>();
    expectTypeOf<Out<typeof c.DeployRungInfoSchema>>().toEqualTypeOf<c.DeployRungInfo>();
    expectTypeOf<Out<typeof c.DeployPlanStepSchema>>().toEqualTypeOf<c.DeployPlanStep>();
    expectTypeOf<Out<typeof c.DeployPlanSchema>>().toEqualTypeOf<c.DeployPlan>();
    expectTypeOf<Out<typeof c.DeployPendingSchema>>().toEqualTypeOf<c.DeployPending>();
    expectTypeOf<Out<typeof c.DeployRunSummarySchema>>().toEqualTypeOf<c.DeployRunSummary>();
    expectTypeOf<Out<typeof c.DeployRunSchema>>().toEqualTypeOf<c.DeployRun>();
    expectTypeOf<Out<typeof c.DeployTimelineDataSchema>>().toEqualTypeOf<c.DeployTimelineData>();
    expectTypeOf<Out<typeof c.DeployTargetProblemSchema>>().toEqualTypeOf<c.DeployTargetProblem>();
    expectTypeOf<Out<typeof c.DeployTargetSchema>>().toEqualTypeOf<c.DeployTarget>();
    expectTypeOf<Out<typeof c.DeployCheckIdSchema>>().toEqualTypeOf<c.DeployCheckId>();
    expectTypeOf<Out<typeof c.DeployCheckStatusSchema>>().toEqualTypeOf<c.DeployCheckStatus>();
    expectTypeOf<Out<typeof c.DeployLockStateSchema>>().toEqualTypeOf<c.DeployLockState>();
    expectTypeOf<Out<typeof c.DeployLockSchema>>().toEqualTypeOf<c.DeployLock>();
    expectTypeOf<Out<typeof c.DeployCheckSchema>>().toEqualTypeOf<c.DeployCheck>();
    expectTypeOf<Out<typeof c.DeployReleaseSchema>>().toEqualTypeOf<c.DeployRelease>();
    expectTypeOf<Out<typeof c.DeployHistoryOutcomeSchema>>().toEqualTypeOf<c.DeployHistoryOutcome>();
    expectTypeOf<Out<typeof c.DeployHistoryEntrySchema>>().toEqualTypeOf<c.DeployHistoryEntry>();
    expectTypeOf<Out<typeof c.DeployLockedDataSchema>>().toEqualTypeOf<c.DeployLockedData>();
    expectTypeOf<Out<typeof c.DeployTargetInvalidDataSchema>>().toEqualTypeOf<c.DeployTargetInvalidData>();
    expectTypeOf<Out<typeof c.DeployReasonSchema>>().toEqualTypeOf<c.DeployReason>();
    expectTypeOf<Out<typeof c.DeployRefusalDataSchema>>().toEqualTypeOf<c.DeployRefusalData>();
  });

  it('deploy Phase 2 (deploy Phase 2 plan §5)', () => {
    expectTypeOf<Out<typeof c.DeploySourceSchema>>().toEqualTypeOf<c.DeploySource>();
    expectTypeOf<Out<typeof c.DeployEnvironmentServerSchema>>().toEqualTypeOf<c.DeployEnvironmentServer>();
    expectTypeOf<Out<typeof c.DeploySiteSchema>>().toEqualTypeOf<c.DeploySite>();
    expectTypeOf<Out<typeof c.DeployWorkerSchema>>().toEqualTypeOf<c.DeployWorker>();
    expectTypeOf<Out<typeof c.DeployCronJobSchema>>().toEqualTypeOf<c.DeployCronJob>();
    expectTypeOf<Out<typeof c.DeployTargetServerSchema>>().toEqualTypeOf<c.DeployTargetServer>();
    expectTypeOf<Out<typeof c.DeployRunServerStateSchema>>().toEqualTypeOf<c.DeployRunServerState>();
    expectTypeOf<Out<typeof c.DeployRunServerSchema>>().toEqualTypeOf<c.DeployRunServer>();
    expectTypeOf<Out<typeof c.DeployPlanServerSchema>>().toEqualTypeOf<c.DeployPlanServer>();
    expectTypeOf<Out<typeof c.DeployTimelineGateSchema>>().toEqualTypeOf<c.DeployTimelineGate>();
    expectTypeOf<
      Out<typeof c.DeployFirewallLockoutDataSchema>
    >().toEqualTypeOf<c.DeployFirewallLockoutData>();
    expectTypeOf<Out<typeof c.DeployUnsafeValueDataSchema>>().toEqualTypeOf<c.DeployUnsafeValueData>();
    expectTypeOf<Out<typeof c.ReleaseGateModeSchema>>().toEqualTypeOf<c.ReleaseGateMode>();
    expectTypeOf<Out<typeof c.ReleaseGateStateSchema>>().toEqualTypeOf<c.ReleaseGateState>();
    expectTypeOf<Out<typeof c.ReleaseGateRequestSchema>>().toEqualTypeOf<c.ReleaseGateRequest>();
    expectTypeOf<Out<typeof c.ReleaseGateResultSchema>>().toEqualTypeOf<c.ReleaseGateResult>();
    expectTypeOf<Out<typeof c.DeployEnvKeySchema>>().toEqualTypeOf<c.DeployEnvKey>();
    expectTypeOf<Out<typeof c.DeployEnvKeysSchema>>().toEqualTypeOf<c.DeployEnvKeys>();
    expectTypeOf<Out<typeof c.DeployEnvChangeSchema>>().toEqualTypeOf<c.DeployEnvChange>();
    expectTypeOf<Out<typeof c.DeployEnvChangedSinceSchema>>().toEqualTypeOf<c.DeployEnvChangedSince>();
    expectTypeOf<Out<typeof c.DeployRepoKeySchema>>().toEqualTypeOf<c.DeployRepoKey>();
    expectTypeOf<Out<typeof c.DeployRepoHostSchema>>().toEqualTypeOf<c.DeployRepoHost>();
    expectTypeOf<Out<typeof c.DeployRepoKeyStateSchema>>().toEqualTypeOf<c.DeployRepoKeyState>();
    expectTypeOf<Out<typeof c.ServerProbeSchema>>().toEqualTypeOf<c.ServerProbe>();
    expectTypeOf<Out<typeof c.ManagedFileSchema>>().toEqualTypeOf<c.ManagedFile>();
    expectTypeOf<Out<typeof c.ManagedSiteSchema>>().toEqualTypeOf<c.ManagedSite>();
    expectTypeOf<Out<typeof c.ManagedWorkerSchema>>().toEqualTypeOf<c.ManagedWorker>();
    expectTypeOf<Out<typeof c.ManagedCronSchema>>().toEqualTypeOf<c.ManagedCron>();
    expectTypeOf<Out<typeof c.FirewallRuleSchema>>().toEqualTypeOf<c.FirewallRule>();
    expectTypeOf<Out<typeof c.ServerFirewallSchema>>().toEqualTypeOf<c.ServerFirewall>();
    expectTypeOf<Out<typeof c.ServerCertificateSchema>>().toEqualTypeOf<c.ServerCertificate>();
    expectTypeOf<Out<typeof c.ServerManagedStateSchema>>().toEqualTypeOf<c.ServerManagedState>();
    expectTypeOf<Out<typeof c.ServerChangeRequestSchema>>().toEqualTypeOf<c.ServerChangeRequest>();
    expectTypeOf<Out<typeof c.ServerOperationSchema>>().toEqualTypeOf<c.ServerOperation>();
    expectTypeOf<Out<typeof c.ServerChangeWarningSchema>>().toEqualTypeOf<c.ServerChangeWarning>();
    expectTypeOf<Out<typeof c.ServerChangeSetSchema>>().toEqualTypeOf<c.ServerChangeSet>();
    expectTypeOf<Out<typeof c.ServerJobStepSchema>>().toEqualTypeOf<c.ServerJobStep>();
    expectTypeOf<Out<typeof c.ServerJobSummarySchema>>().toEqualTypeOf<c.ServerJobSummary>();
    expectTypeOf<Out<typeof c.ServerJobSchema>>().toEqualTypeOf<c.ServerJob>();
    expectTypeOf<Out<typeof c.ServerChangeTimelineDataSchema>>().toEqualTypeOf<c.ServerChangeTimelineData>();
    expectTypeOf<(typeof c.SERVER_JOB_STEP_IDS)[number]>().toEqualTypeOf<c.ServerJobStepId>();
    expectTypeOf<(typeof c.DEPLOY_SERVER_REASONS)[number]>().toEqualTypeOf<c.DeployServerReason>();
  });

  it('deploy Phase 3 (deploy Phase 3 plan §5, 2.31.0)', () => {
    expectTypeOf<Out<typeof c.ProvisionProfileSchema>>().toEqualTypeOf<c.ProvisionProfile>();
    expectTypeOf<Out<typeof c.ProvisionStepRequestSchema>>().toEqualTypeOf<c.ProvisionStepRequest>();
    expectTypeOf<Out<typeof c.ProvisionCheckSchema>>().toEqualTypeOf<c.ProvisionCheck>();
    expectTypeOf<Out<typeof c.ProvisionPlanSchema>>().toEqualTypeOf<c.ProvisionPlan>();
    expectTypeOf<Out<typeof c.ProvisionRunSummarySchema>>().toEqualTypeOf<c.ProvisionRunSummary>();
    expectTypeOf<Out<typeof c.ProvisionRunSchema>>().toEqualTypeOf<c.ProvisionRun>();
    expectTypeOf<Out<typeof c.ProvisionTimelineDataSchema>>().toEqualTypeOf<c.ProvisionTimelineData>();
    expectTypeOf<(typeof c.PROVISION_MODULES)[number]>().toEqualTypeOf<c.ProvisionModuleId>();
    expectTypeOf<(typeof c.PROVISION_STEPS)[number]>().toEqualTypeOf<c.ProvisionStepId>();
    expectTypeOf<(typeof c.PROVISION_WARNINGS)[number]>().toEqualTypeOf<c.ProvisionWarning>();
  });

  it('deploy Phase 4 (deploy Phase 4 plan §5, 2.36.0)', () => {
    expectTypeOf<Out<typeof c.DeploySmokeCheckSchema>>().toEqualTypeOf<c.DeploySmokeCheck>();
    expectTypeOf<Out<typeof c.DeploySmokeSchema>>().toEqualTypeOf<c.DeploySmoke>();
    expectTypeOf<Out<typeof c.SmokeCheckResultSchema>>().toEqualTypeOf<c.SmokeCheckResult>();
    expectTypeOf<Out<typeof c.SmokeRunSummarySchema>>().toEqualTypeOf<c.SmokeRunSummary>();
    expectTypeOf<Out<typeof c.SmokeRunSchema>>().toEqualTypeOf<c.SmokeRun>();
    expectTypeOf<Out<typeof c.SmokeTimelineDataSchema>>().toEqualTypeOf<c.SmokeTimelineData>();
    expectTypeOf<Out<typeof c.DeployLogSourceSchema>>().toEqualTypeOf<c.DeployLogSource>();
    expectTypeOf<Out<typeof c.DeployLogLineSchema>>().toEqualTypeOf<c.DeployLogLine>();
    expectTypeOf<Out<typeof c.DeployLogReadSchema>>().toEqualTypeOf<c.DeployLogRead>();
    expectTypeOf<Out<typeof c.ServerAuditSchema>>().toEqualTypeOf<c.ServerAudit>();
    expectTypeOf<Out<typeof c.BackupChangeRequestSchema>>().toEqualTypeOf<c.BackupChangeRequest>();
    expectTypeOf<Out<typeof c.HeartbeatChangeRequestSchema>>().toEqualTypeOf<c.HeartbeatChangeRequest>();
    expectTypeOf<
      Out<typeof c.MonitorAccessChangeRequestSchema>
    >().toEqualTypeOf<c.MonitorAccessChangeRequest>();
    expectTypeOf<Out<typeof c.MonitorAccessSourceSchema>>().toEqualTypeOf<c.MonitorAccessSource>();
    expectTypeOf<Out<typeof c.ServerBackupSchema>>().toEqualTypeOf<c.ServerBackup>();
    expectTypeOf<Out<typeof c.ServerHeartbeatSchema>>().toEqualTypeOf<c.ServerHeartbeat>();
    expectTypeOf<Out<typeof c.DeployCiStatusSchema>>().toEqualTypeOf<c.DeployCiStatus>();
    expectTypeOf<Out<typeof c.DeployCiPlanSchema>>().toEqualTypeOf<c.DeployCiPlan>();
    expectTypeOf<Out<typeof c.DeployCiServerStatusSchema>>().toEqualTypeOf<c.DeployCiServerStatus>();
    expectTypeOf<Out<typeof c.DeployCiJumpStatusSchema>>().toEqualTypeOf<c.DeployCiJumpStatus>();
    expectTypeOf<Out<typeof c.DeployCiPlanServerSchema>>().toEqualTypeOf<c.DeployCiPlanServer>();
    expectTypeOf<Out<typeof c.DeployCiPlanJumpSchema>>().toEqualTypeOf<c.DeployCiPlanJump>();
    expectTypeOf<Out<typeof c.DeployCiProviderSchema>>().toEqualTypeOf<c.DeployCiProvider>();
    expectTypeOf<Out<typeof c.SiteImageSchema>>().toEqualTypeOf<c.SiteImage>();
    expectTypeOf<Out<typeof c.ImagePlanSchema>>().toEqualTypeOf<c.ImagePlan>();
    expectTypeOf<Out<typeof c.ImagePlanRequestSchema>>().toEqualTypeOf<c.ImagePlanRequest>();
    expectTypeOf<Out<typeof c.ReviewSessionImageSchema>>().toEqualTypeOf<c.ReviewSessionImage>();
    expectTypeOf<Out<typeof c.ReviewTargetSchema>>().toEqualTypeOf<c.ReviewTarget>();
    expectTypeOf<(typeof c.AUDIT_FINDING_IDS)[number]>().toEqualTypeOf<c.AuditFindingId>();
  });

  it('EXPLAIN, server activity, users and schema diff (WP 4.1 for WPs 5.9–5.12)', () => {
    expectTypeOf<Out<typeof c.DriverFeatureSchema>>().toEqualTypeOf<c.DriverFeature>();
    expectTypeOf<(typeof c.DRIVER_FEATURES)[number]>().toEqualTypeOf<c.DriverFeature>();
    expectTypeOf<Out<typeof c.ExplainHighlightSchema>>().toEqualTypeOf<c.ExplainHighlight>();
    expectTypeOf<Out<typeof c.ExplainPlanSchema>>().toEqualTypeOf<c.ExplainPlan>();
    expectTypeOf<Out<typeof c.ExplainExportSchema>>().toEqualTypeOf<c.ExplainExport>();
    expectTypeOf<Out<typeof c.DiagramExportSchema>>().toEqualTypeOf<c.DiagramExport>();
    expectTypeOf<Out<typeof c.ChartDataSchema>>().toEqualTypeOf<c.ChartData>();
    expectTypeOf<Out<typeof c.ChartExportSchema>>().toEqualTypeOf<c.ChartExport>();
    expectTypeOf<Out<typeof c.SchemaTablesSchema>>().toEqualTypeOf<c.BoundedList<c.TableStructure>>();
    expectTypeOf<Out<typeof c.ServerProcessSchema>>().toEqualTypeOf<c.ServerProcess>();
    expectTypeOf<Out<typeof c.ServerLockSchema>>().toEqualTypeOf<c.ServerLock>();
    expectTypeOf<Out<typeof c.ServerStatusSchema>>().toEqualTypeOf<c.ServerStatus>();
    expectTypeOf<Out<typeof c.ServerVariableSchema>>().toEqualTypeOf<c.ServerVariable>();
    expectTypeOf<Out<typeof c.DbPrincipalSchema>>().toEqualTypeOf<c.DbPrincipal>();
    expectTypeOf<Out<typeof c.PrivilegeGrantSchema>>().toEqualTypeOf<c.PrivilegeGrant>();
    expectTypeOf<Out<typeof c.PrincipalDraftSchema>>().toEqualTypeOf<c.PrincipalDraft>();
    expectTypeOf<Out<typeof c.SecurityOperationSchema>>().toEqualTypeOf<c.SecurityOperation>();
    expectTypeOf<Out<typeof c.SchemaScopeSchema>>().toEqualTypeOf<c.SchemaScope>();
    expectTypeOf<Out<typeof c.DiffObjectKindSchema>>().toEqualTypeOf<c.DiffObjectKind>();
    expectTypeOf<(typeof c.DIFF_OBJECT_KINDS)[number]>().toEqualTypeOf<c.DiffObjectKind>();
    expectTypeOf<Out<typeof c.DiffOptionsSchema>>().toEqualTypeOf<c.DiffOptions>();
    expectTypeOf<Out<typeof c.DiffItemSchema>>().toEqualTypeOf<c.DiffItem>();
    expectTypeOf<Out<typeof c.SchemaDiffSchema>>().toEqualTypeOf<c.SchemaDiff>();
    expectTypeOf<Out<typeof c.PrincipalRefSchema>>().toEqualTypeOf<c.PrincipalRef>();
    expectTypeOf<Out<typeof c.KillTargetSchema>>().toEqualTypeOf<c.KillTarget>();
    expectTypeOf<Out<typeof c.ServerProcessListSchema>>().toEqualTypeOf<c.BoundedList<c.ServerProcess>>();
    expectTypeOf<Out<typeof c.ServerLockListSchema>>().toEqualTypeOf<c.BoundedList<c.ServerLock>>();
    expectTypeOf<Out<typeof c.DbPrincipalListSchema>>().toEqualTypeOf<c.DbPrincipalList>();
    expectTypeOf<Out<typeof c.SecurityCapabilitiesSchema>>().toEqualTypeOf<c.SecurityCapabilities>();
    expectTypeOf<Out<typeof c.PrivilegeGrantListSchema>>().toEqualTypeOf<c.BoundedList<c.PrivilegeGrant>>();
  });

  it('capture, snapshots and masking (capture and snapshot design §8, §13, §16, 2.34.0)', () => {
    expectTypeOf<Out<typeof c.QueryFactsSchema>>().toEqualTypeOf<c.QueryFacts>();
    expectTypeOf<Out<typeof c.QueryBindingSchema>>().toEqualTypeOf<c.QueryBinding>();
    expectTypeOf<Out<typeof c.CaptureModeSchema>>().toEqualTypeOf<c.CaptureMode>();
    expectTypeOf<Out<typeof c.CaptureModeStateSchema>>().toEqualTypeOf<c.CaptureModeState>();
    expectTypeOf<Out<typeof c.CapturedRequestSummarySchema>>().toEqualTypeOf<c.CapturedRequestSummary>();
    expectTypeOf<Out<typeof c.CapturedBodySchema>>().toEqualTypeOf<c.CapturedBody>();
    expectTypeOf<Out<typeof c.CapturedQuerySchema>>().toEqualTypeOf<c.CapturedQuery>();
    expectTypeOf<Out<typeof c.CapturedLogSchema>>().toEqualTypeOf<c.CapturedLog>();
    expectTypeOf<Out<typeof c.CapturedExceptionSchema>>().toEqualTypeOf<c.CapturedException>();
    expectTypeOf<Out<typeof c.CapturedMailSchema>>().toEqualTypeOf<c.CapturedMail>();
    expectTypeOf<Out<typeof c.CapturedJobSchema>>().toEqualTypeOf<c.CapturedJob>();
    expectTypeOf<Out<typeof c.CapturedRequestSchema>>().toEqualTypeOf<c.CapturedRequest>();
    expectTypeOf<Out<typeof c.CapturedRequestPageSchema>>().toEqualTypeOf<c.CapturedRequestPage>();
    expectTypeOf<Out<typeof c.SnapshotSchema>>().toEqualTypeOf<c.Snapshot>();
    expectTypeOf<Out<typeof c.SnapshotActionSchema>>().toEqualTypeOf<c.SnapshotAction>();
    expectTypeOf<Out<typeof c.SnapshotPlanSchema>>().toEqualTypeOf<c.SnapshotPlan>();
    expectTypeOf<Out<typeof c.SnapshotRowSchema>>().toEqualTypeOf<c.SnapshotRow>();
    expectTypeOf<Out<typeof c.RowsDiffTableSchema>>().toEqualTypeOf<c.RowsDiffTable>();
    expectTypeOf<Out<typeof c.RowsDiffSchema>>().toEqualTypeOf<c.RowsDiff>();
    expectTypeOf<Out<typeof c.MaskingFunctionSchema>>().toEqualTypeOf<c.MaskingFunction>();
    expectTypeOf<Out<typeof c.DatabaseMaskingSchema>>().toEqualTypeOf<c.DatabaseMasking>();
    expectTypeOf<Out<typeof c.DatabaseProjectSectionSchema>>().toEqualTypeOf<c.DatabaseProjectSection>();
  });

  it('query parameters, cloud connections, editor groups and chart metadata (WP 4.1 for WPs 5.13–5.15, 5.19)', () => {
    expectTypeOf<Out<typeof c.ParameterStyleSchema>>().toEqualTypeOf<c.ParameterStyle>();
    expectTypeOf<Out<typeof c.QueryParamsSchema>>().toEqualTypeOf<c.QueryParams>();
    expectTypeOf<Out<typeof c.TunnelConfigSchema>>().toEqualTypeOf<c.TunnelConfig>();
    expectTypeOf<Out<typeof c.AuthConfigSchema>>().toEqualTypeOf<c.AuthConfig>();
    expectTypeOf<Out<typeof c.ChartSpecSchema>>().toEqualTypeOf<c.ChartSpec>();
    expectTypeOf<Out<typeof c.SavedQueryMetaSchema>>().toEqualTypeOf<c.SavedQueryMeta>();
  });

  it('the plugin manager (WP 5.2, 2.48.0)', () => {
    expectTypeOf<Out<typeof c.PluginPublisherSchema>>().toEqualTypeOf<c.PluginPublisher>();
    expectTypeOf<Out<typeof c.PluginClaimsSchema>>().toEqualTypeOf<c.PluginClaims>();
    expectTypeOf<Out<typeof c.ConformanceEngineResultSchema>>().toEqualTypeOf<c.ConformanceEngineResult>();
    expectTypeOf<Out<typeof c.ConformanceSummarySchema>>().toEqualTypeOf<c.ConformanceSummary>();
    expectTypeOf<Out<typeof c.PluginVersionListingSchema>>().toEqualTypeOf<c.PluginVersionListing>();
    expectTypeOf<Out<typeof c.PluginListingSchema>>().toEqualTypeOf<c.PluginListing>();
    expectTypeOf<Out<typeof c.PluginIndexSchema>>().toEqualTypeOf<c.PluginIndex>();
    expectTypeOf<Out<typeof c.InstalledPluginSchema>>().toEqualTypeOf<c.InstalledPlugin>();
    expectTypeOf<Out<typeof c.PluginProgressSchema>>().toEqualTypeOf<c.PluginProgress>();
  });

  it('the monitor applet, Phase 1 (monitor applet design §4.13, 2.58.0)', () => {
    expectTypeOf<Out<typeof c.MonitorAccessSchema>>().toEqualTypeOf<c.MonitorAccess>();
    expectTypeOf<Out<typeof c.MonitoredServerSchema>>().toEqualTypeOf<c.MonitoredServer>();
    expectTypeOf<Out<typeof c.MonitorServerDetailSchema>>().toEqualTypeOf<c.MonitorServerDetail>();
    expectTypeOf<Out<typeof c.MonitorAvailableServerSchema>>().toEqualTypeOf<c.MonitorAvailableServer>();
    expectTypeOf<Out<typeof c.MonitorServerListSchema>>().toEqualTypeOf<c.MonitorServerList>();
    expectTypeOf<Out<typeof c.MonitorSeriesSchema>>().toEqualTypeOf<c.MonitorSeries>();
    expectTypeOf<Out<typeof c.MonitorSampleValueSchema>>().toEqualTypeOf<c.MonitorSampleValue>();
    expectTypeOf<Out<typeof c.MonitorServiceSchema>>().toEqualTypeOf<c.MonitorService>();
    expectTypeOf<Out<typeof c.MonitorLogSourceSchema>>().toEqualTypeOf<c.MonitorLogSource>();
    expectTypeOf<Out<typeof c.MonitorLogEntrySchema>>().toEqualTypeOf<c.MonitorLogEntry>();
    expectTypeOf<Out<typeof c.MonitorLogFilterSchema>>().toEqualTypeOf<c.MonitorLogFilter>();
    expectTypeOf<Out<typeof c.MonitorErrorGroupSummarySchema>>().toEqualTypeOf<c.MonitorErrorGroupSummary>();
    expectTypeOf<Out<typeof c.MonitorErrorGroupSchema>>().toEqualTypeOf<c.MonitorErrorGroup>();
    expectTypeOf<Out<typeof c.MonitorUpdatesSchema>>().toEqualTypeOf<c.MonitorUpdates>();
    expectTypeOf<Out<typeof c.MonitorRulesSchema>>().toEqualTypeOf<c.MonitorRules>();
    expectTypeOf<Out<typeof c.MonitorAlertSchema>>().toEqualTypeOf<c.MonitorAlert>();
    expectTypeOf<Out<typeof c.MonitorRuleIdSchema>>().toEqualTypeOf<c.MonitorRuleId>();
  });
});

import { z } from 'zod';

import { method, VoidResult } from '#contracts/catalog';
import { MAX_RUNTIMES } from '#contracts/runtimes';
import {
  CodeScratchpadDraftSchema,
  CodeScratchpadListSchema,
  CodeScratchpadPatchSchema,
  CodeScratchpadSchema,
  CodeSharedScratchpadSchema,
  CodeTextSchema,
  SharedFileNameSchema,
} from './scratchpads';
import {
  CodeMarkdownPathSchema,
  CodeMarkdownTextSchema,
  CodeRunRecordSchema,
  CodeRunSummarySchema,
} from './history';
import { CodeRunLevelSchema, CodeScratchpadRefSchema } from './levels';
import { CodeLintFindingSchema } from './lint';
import { CodePhpRuntimeSchema } from './runtimes';
import { CodeInlineParamsSchema, CodeInlineResultSchema } from './queries';
import { CodeEnvironmentInfoSchema, CodeEnvironmentSettingsSchema, CodeRunTargetSchema } from './targets';

// Run-code design §5 and §10; query-lens design §7.

const byId = z.object({ id: z.string() });
const byRun = z.object({ runId: z.string() });
const project = { projectId: z.string() };

/**
 * Where a run happens: a Project environment (projectId + environmentKey), a picked local folder (target, with or
 * without a projectId), or neither (a global scratchpad run in no folder). How safely: a level, or the run-code
 * design's rollback flag (true is 'dryRun', false is 'write'), exactly one of the two. Which scratchpad: a personal one
 * (scratchpadId) or a shared file of the Project (sharedFileName, which names traces code://<name> and keeps history).
 */
export const CodeRunParamsSchema = z
  .object({
    code: CodeTextSchema,
    scratchpadId: z.string().optional(),
    projectId: z.string().optional(),
    environmentKey: z.string().optional(),
    target: CodeRunTargetSchema.optional(),
    level: CodeRunLevelSchema.optional(),
    rollback: z.boolean().optional(),
    sharedFileName: SharedFileNameSchema.optional(),
  })
  .superRefine((params, ctx) => {
    if (params.environmentKey !== undefined && params.projectId === undefined)
      ctx.addIssue({ code: 'custom', message: 'An environment needs its Project', path: ['environmentKey'] });
    if (params.projectId !== undefined && params.environmentKey === undefined && params.target === undefined)
      ctx.addIssue({
        code: 'custom',
        message: 'A Project run needs an environment or a target',
        path: ['projectId'],
      });
    if ((params.level === undefined) === (params.rollback === undefined))
      ctx.addIssue({
        code: 'custom',
        message: 'A run needs a level or the rollback flag, not both',
        path: ['level'],
      });
    if (params.sharedFileName !== undefined && params.projectId === undefined)
      ctx.addIssue({
        code: 'custom',
        message: 'A shared scratchpad needs its Project',
        path: ['sharedFileName'],
      });
    if (params.sharedFileName !== undefined && params.scratchpadId !== undefined)
      ctx.addIssue({
        code: 'custom',
        message: 'A run is of a personal or a shared scratchpad, not both',
        path: ['sharedFileName'],
      });
  });

// The code work packages are numbered 8.x (C1 = 8.1 … C4 = 8.4); the core implements code.* in C2, so their impl is
// '8.2'.
export const CODE_METHODS = {
  // Personal scratchpads of that Project plus global ones (projectId null); shared files of that Project.
  'code.scratchpads.list': method(
    z.object({ projectId: z.string().optional() }),
    CodeScratchpadListSchema,
    '8.2',
  ),
  'code.scratchpads.get': method(byId, CodeScratchpadSchema, '8.2'),
  'code.scratchpads.create': method(
    z.object({ draft: CodeScratchpadDraftSchema }),
    CodeScratchpadSchema,
    '8.2',
  ),
  'code.scratchpads.update': method(
    z.object({ id: z.string(), patch: CodeScratchpadPatchSchema }),
    CodeScratchpadSchema,
    '8.2',
  ),
  'code.scratchpads.remove': method(byId, VoidResult, '8.2'),
  // 'exists': the file is there and overwrite was false, so nothing was written; ask, then retry with overwrite.
  'code.scratchpads.saveToRepository': method(
    z.object({ id: z.string(), overwrite: z.boolean().default(false) }),
    z.object({ status: z.enum(['written', 'exists']), path: z.string() }),
    '8.2',
  ),
  // beyond spec §5: the Save of an edited shared scratchpad (§4).
  'code.scratchpads.writeShared': method(
    z.object({ ...project, fileName: SharedFileNameSchema, code: CodeTextSchema }),
    CodeSharedScratchpadSchema,
    '8.2',
  ),
  // beyond spec §5: the code.environments section, which the target chip shows and nothing else could edit.
  'code.environments.list': method(z.object(project), z.array(CodeEnvironmentInfoSchema), '8.2'),
  // beyond spec §5: writes the project file (so the Project needs one); null settings remove the entry.
  'code.environments.save': method(
    z.object({ ...project, environmentKey: z.string(), settings: CodeEnvironmentSettingsSchema.nullable() }),
    VoidResult,
    '8.2',
  ),
  // Everything about the run itself arrives as code.run.event and code.run.finished.
  'code.run': method(CodeRunParamsSchema, byRun, '8.2'),
  'code.cancel': method(byRun, VoidResult, '8.2'),
  // php is null when detection finds nothing; TOOL_NOT_FOUND only for a bad code.phpBinary setting.
  'code.detect': method(
    z
      .object({ projectId: z.string().optional(), path: z.string().optional() })
      .refine((params) => params.projectId === undefined || params.path === undefined, {
        message: 'Detect for a Project or a folder, not both',
      }),
    z.object({
      php: z.object({ binary: z.string(), version: z.string() }).nullable(),
      laravel: z.boolean(),
      dockerServices: z.array(z.string()),
    }),
    '8.2',
  ),
  // 2.77.0: the PHP runtimes the core finds, for code.phpBinary's picker, each with whether it can run code (Lerd's
  // wrapper can; it never serves). `refresh` looks again instead of answering from the core's cache.
  'code.runtimes': method(
    z.strictObject({ refresh: z.boolean().optional() }),
    z.object({ php: z.array(CodePhpRuntimeSchema).max(MAX_RUNTIMES) }),
    '8.2',
  ),
  // From Composer's classmap and PSR-4 folders; local Projects only.
  'code.classNames': method(z.object(project), z.array(z.string()), '8.2'),

  // Query-lens design §7. The catalog's impl takes no letter, so all are '8.6': C6a (WP 8.6a) implements code.apply
  // and code.lint, C6b (WP 8.6b) the rest, and the mock gets them in C7 (WP 8.7). Until then they reject UNSUPPORTED.
  // Runs a Dry run's code again and commits only if its writes match (§5.5); answers with the Apply run's id.
  'code.apply': method(byRun, byRun, '8.6'),
  'code.lint': method(z.object({ code: CodeTextSchema }), z.array(CodeLintFindingSchema), '8.6'),
  'code.queries.inline': method(CodeInlineParamsSchema, CodeInlineResultSchema, '8.6'),
  // Newest first; `next` is the `before` of the following page.
  'code.history.list': method(
    z.object({
      scratchpad: CodeScratchpadRefSchema,
      before: z.string().optional(),
      limit: z.number().int().min(1).max(100).default(20),
    }),
    z.object({ runs: z.array(CodeRunSummarySchema), next: z.string().nullable() }),
    '8.6',
  ),
  'code.history.get': method(byRun, CodeRunRecordSchema, '8.6'),
  'code.history.remove': method(byRun, VoidResult, '8.6'),
  'code.history.clear': method(z.object({ scratchpad: CodeScratchpadRefSchema }), VoidResult, '8.6'),
  'code.exportMarkdown': method(
    z.object({ path: CodeMarkdownPathSchema, markdown: CodeMarkdownTextSchema }),
    VoidResult,
    '8.6',
  ),
} as const;

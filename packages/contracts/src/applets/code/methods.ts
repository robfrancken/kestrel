import { z } from 'zod';

import { method, VoidResult } from '#contracts/catalog';
import {
  CodeScratchpadDraftSchema,
  CodeScratchpadListSchema,
  CodeScratchpadPatchSchema,
  CodeScratchpadSchema,
  CodeSharedScratchpadSchema,
  CodeTextSchema,
  SharedFileNameSchema,
} from './scratchpads';
import { CodeEnvironmentInfoSchema, CodeEnvironmentSettingsSchema, CodeRunTargetSchema } from './targets';

// Run-code design §5 and §10.

const byId = z.object({ id: z.string() });
const project = { projectId: z.string() };

/**
 * Where a run happens: a Project environment (projectId + environmentKey), a picked local folder (target, with or
 * without a projectId), or neither (a global scratchpad run in no folder).
 */
export const CodeRunParamsSchema = z
  .object({
    code: CodeTextSchema,
    scratchpadId: z.string().optional(),
    projectId: z.string().optional(),
    environmentKey: z.string().optional(),
    target: CodeRunTargetSchema.optional(),
    rollback: z.boolean(),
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
  'code.run': method(CodeRunParamsSchema, z.object({ runId: z.string() }), '8.2'),
  'code.cancel': method(z.object({ runId: z.string() }), VoidResult, '8.2'),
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
  // From Composer's classmap and PSR-4 folders; local Projects only.
  'code.classNames': method(z.object(project), z.array(z.string()), '8.2'),
} as const;

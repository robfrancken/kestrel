import { z } from 'zod';

import { ENVIRONMENT_KEY_PATTERN } from '#contracts/projects';

// Run-code design §4: personal scratchpads (in the core's database) and shared ones (files in the Project folder).

/** The most code a scratchpad or a run may hold, in UTF-8 bytes. */
export const SCRATCHPAD_CODE_MAX_BYTES = 1_048_576;

export interface CodeScratchpad {
  id: string;
  name: string;
  code: string;
  projectId: string | null;
  environmentKey: string | null; // null whenever projectId is
  createdAt: string;
  updatedAt: string;
}

export interface CodeScratchpadDraft {
  name: string;
  code: string;
  projectId: string | null;
  environmentKey: string | null;
}

export type CodeScratchpadPatch = Partial<CodeScratchpadDraft>;

/** A file in <rootPath>/.<executableName>/code/ (§4 "Shared scratchpads"). */
export interface CodeSharedScratchpad {
  projectId: string;
  fileName: string;
  name: string;
  code: string;
  updatedAt: string;
}

export interface CodeScratchpadList {
  personal: CodeScratchpad[];
  shared: CodeSharedScratchpad[];
}

/** Any shared file a teammate may have named by hand (no '..' either); scratchpadFileName() output always matches. */
export const SHARED_FILE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*\.php$/;

const SLUG_MAX = 60;

/**
 * The file name Save to repository writes: ASCII-folded, lowercase, every run of other characters becomes '-',
 * trimmed of hyphens, at most 60 characters, then '.php'. Pure, so the core and the mock name files identically.
 */
export function scratchpadFileName(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SLUG_MAX)
    .replace(/-+$/, '');
  return `${slug || 'scratchpad'}.php`;
}

export const SharedFileNameSchema = z
  .string()
  .regex(SHARED_FILE_NAME_PATTERN)
  .refine((name) => !name.includes('..'), 'A shared file name may not contain ".."');

/** Code of at most SCRATCHPAD_CODE_MAX_BYTES in UTF-8. */
export const CodeTextSchema = z
  .string()
  .refine(
    (code) => new TextEncoder().encode(code).length <= SCRATCHPAD_CODE_MAX_BYTES,
    `Code may be at most ${SCRATCHPAD_CODE_MAX_BYTES} bytes`,
  );

const nameSchema = z.string().trim().min(1).max(100);
const environmentKeySchema = z.string().regex(ENVIRONMENT_KEY_PATTERN);

/** environmentKey needs a projectId: checked where both are present (a patch may change either alone). */
function environmentNeedsProject(
  value: { projectId?: string | null; environmentKey?: string | null },
  ctx: z.core.$RefinementCtx,
): void {
  if (value.environmentKey != null && value.projectId === null)
    ctx.addIssue({
      code: 'custom',
      message: 'A scratchpad without a Project has no environment',
      path: ['environmentKey'],
    });
}

export const CodeScratchpadSchema = z.object({
  id: z.string(),
  name: z.string(),
  code: z.string(),
  projectId: z.string().nullable(),
  environmentKey: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const CodeScratchpadDraftSchema = z
  .object({
    name: nameSchema,
    code: CodeTextSchema,
    projectId: z.string().nullable(),
    environmentKey: environmentKeySchema.nullable(),
  })
  .superRefine(environmentNeedsProject);

export const CodeScratchpadPatchSchema = z
  .object({
    name: nameSchema.optional(),
    code: CodeTextSchema.optional(),
    projectId: z.string().nullable().optional(),
    environmentKey: environmentKeySchema.nullable().optional(),
  })
  .superRefine(environmentNeedsProject);

export const CodeSharedScratchpadSchema = z.object({
  projectId: z.string(),
  fileName: SharedFileNameSchema,
  name: z.string(),
  code: z.string(),
  updatedAt: z.string(),
});

export const CodeScratchpadListSchema = z.object({
  personal: z.array(CodeScratchpadSchema),
  shared: z.array(CodeSharedScratchpadSchema),
});

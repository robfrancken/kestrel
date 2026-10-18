import { z } from 'zod';

import { suiteError } from '#contracts/errors';
import { SharedFileNameSchema } from './scratchpads';

// Query-lens design §5.1 and §7: the graded safety levels of a run, and which scratchpad a run's history belongs to.

/** 'dryRun' as in the suite safety catalogue. Apply isn't one: it only runs through code.apply. */
export const CODE_RUN_LEVELS = ['readOnly', 'dryRun', 'write'] as const;

export type CodeRunLevel = (typeof CODE_RUN_LEVELS)[number];

/** What history and the Project timeline record about a run. */
export type CodeRecordedLevel = CodeRunLevel | 'apply';

/** A personal scratchpad by id, or a shared file of a Project by name. */
export type CodeScratchpadRef =
  { source: 'personal'; scratchpadId: string } | { source: 'shared'; projectId: string; fileName: string };

// beyond spec §7: a shared constant, so the core and the mock agree.
/** Apply is accepted this long after its dry run finished (§5.5, the suite preview window). */
export const CODE_APPLY_WINDOW_MS = 15 * 60_000;

// beyond spec §7: one mapping for the core and the mock.
/**
 * The level of a code.run. The run-code design's rollback flag maps onto the levels: true is 'dryRun', false is
 * 'write'; `level` wins when both are given. The params schema requires exactly one, and a run never assumes a level,
 * so neither is INVALID_INPUT.
 */
export function runLevel(params: {
  level?: CodeRunLevel | undefined;
  rollback?: boolean | undefined;
}): CodeRunLevel {
  if (params.level !== undefined) return params.level;
  if (params.rollback !== undefined) return params.rollback ? 'dryRun' : 'write';
  throw suiteError('INVALID_INPUT', 'A code run needs a level');
}

export const CodeRunLevelSchema = z.enum(CODE_RUN_LEVELS);

export const CodeRecordedLevelSchema = z.enum([...CODE_RUN_LEVELS, 'apply']);

export const CodeScratchpadRefSchema = z.discriminatedUnion('source', [
  z.object({ source: z.literal('personal'), scratchpadId: z.string() }),
  z.object({ source: z.literal('shared'), projectId: z.string(), fileName: SharedFileNameSchema }),
]);

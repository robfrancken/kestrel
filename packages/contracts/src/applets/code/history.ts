import { z } from 'zod';

import { EnvironmentTagSchema, type EnvironmentTag } from '#contracts/connections';
import { EnvironmentKeySchema } from '#contracts/projects';
import {
  CodeRunEventSchema,
  CodeRunOutcomeSchema,
  CodeWriteSchema,
  type CodeRunEvent,
  type CodeRunOutcome,
  type CodeWrite,
} from './events';
import { CodeRecordedLevelSchema, type CodeRecordedLevel } from './levels';
import { CodeLintRuleSchema, type CodeLintRule } from './lint';
import { LocalAbsolutePathSchema } from './targets';
import { utf8Text } from '#contracts/text';

// Query-lens design §6.1 and §6.3: each scratchpad's run history and the Markdown export. Amendments 4–5: the code
// applet's entries in the Project timeline.

// beyond spec §7: shared constants, so the core and the mock agree.
/** What a stored run's snapshot keeps, in bytes of JSON (§6.1). */
export const CODE_SNAPSHOT_LIMITS = {
  bytes: 1_048_576,
  querySqlBytes: 4096,
  dumpBytes: 262_144,
  outputBytes: 65_536,
} as const;

/** All stored snapshots together, and the in-memory hour (§6.1). */
export const CODE_HISTORY_LIMITS = { totalBytes: 268_435_456, memoryRuns: 50, memoryMs: 3_600_000 } as const;

export const CODE_MARKDOWN_MAX_BYTES = 5 * 1024 * 1024;

export interface CodeRunSummary {
  runId: string;
  startedAt: string;
  durationMs: number;
  outcome: CodeRunOutcome;
  level: CodeRecordedLevel;
  php: string | null;
  projectId: string | null;
  environment: { key: string; name: string; tag: EnvironmentTag } | null;
  target: string; // the run's target label, as the approval showed it
  queries: { count: number; totalMs: number; truncated: boolean };
  writes: CodeWrite[] | null;
  applyOf: string | null;
  valuesKept: boolean; // whether this copy holds results, dumps, output, bindings and exception messages
  codeSha256: string; // lowercase hex
  /** The PHP process's exit status, as code.run.finished gave it (2.83.0); absent from an older core. */
  exitCode?: number | null;
}

/** A stored run: its summary, code and redacted events. */
export interface CodeRunRecord extends CodeRunSummary {
  code: string;
  events: CodeRunEvent[];
  snapshotTruncated: boolean;
}

// beyond spec §7: amendments 4–5 move the run audit into the Project timeline.
/**
 * The `data` of the code applet's Project timeline entries (kind 'codeRun', whatever the level): every run in a
 * protected environment, and every Dry run and Apply. Never the full code, values or output.
 */
export interface CodeTimelineData {
  runId: string;
  level: CodeRecordedLevel;
  outcome: CodeRunOutcome | null; // null until the run finishes: "interrupted" after a crash
  scratchpad: string;
  target: string;
  approvalId: string | null;
  durationMs: number | null;
  lintRules: CodeLintRule[];
  queries: { count: number; totalMs: number } | null;
  writes: CodeWrite[] | null;
  applyOf: string | null;
  php: string | null;
  codeSha256: string;
  codeExcerpt: string; // the first CODE_TIMELINE_EXCERPT_BYTES of the code, cut on a character boundary
}

export const CODE_TIMELINE_EXCERPT_BYTES = 2048;

const count = z.number().int().nonnegative();
const ms = z.number().nonnegative();
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);

export const CodeRunSummarySchema = z.object({
  runId: z.string(),
  startedAt: z.string(),
  durationMs: ms,
  outcome: CodeRunOutcomeSchema,
  level: CodeRecordedLevelSchema,
  php: z.string().nullable(),
  projectId: z.string().nullable(),
  environment: z
    .object({ key: EnvironmentKeySchema, name: z.string(), tag: EnvironmentTagSchema })
    .nullable(),
  target: z.string(),
  queries: z.object({ count, totalMs: ms, truncated: z.boolean() }),
  writes: z.array(CodeWriteSchema).nullable(),
  applyOf: z.string().nullable(),
  valuesKept: z.boolean(),
  codeSha256: sha256,
  exitCode: z.number().int().nullable().optional(),
});

export const CodeRunRecordSchema = CodeRunSummarySchema.extend({
  code: z.string(),
  events: z.array(CodeRunEventSchema),
  snapshotTruncated: z.boolean(),
});

export const CodeTimelineDataSchema = z.object({
  runId: z.string(),
  level: CodeRecordedLevelSchema,
  outcome: CodeRunOutcomeSchema.nullable(),
  scratchpad: z.string(),
  target: z.string(),
  approvalId: z.string().nullable(),
  durationMs: ms.nullable(),
  lintRules: z.array(CodeLintRuleSchema),
  queries: z.object({ count, totalMs: ms }).nullable(),
  writes: z.array(CodeWriteSchema).nullable(),
  applyOf: z.string().nullable(),
  php: z.string().nullable(),
  codeSha256: sha256,
  codeExcerpt: utf8Text(CODE_TIMELINE_EXCERPT_BYTES, 'A code excerpt'),
});

/** Where code.exportMarkdown writes: an absolute local path ending in .md. */
export const CodeMarkdownPathSchema = LocalAbsolutePathSchema.regex(/\.md$/i, 'The file must end in .md');

export const CodeMarkdownTextSchema = utf8Text(CODE_MARKDOWN_MAX_BYTES, 'Markdown');

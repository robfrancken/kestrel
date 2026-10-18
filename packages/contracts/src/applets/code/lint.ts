import { z } from 'zod';

// Query-lens design §5.6: the pre-run lint's findings. Advisory: a finding never blocks a run by itself.

export const CODE_LINT_RULES = [
  'truncate',
  'forceDelete',
  'rawStatement',
  'migrate',
  'schema',
  'shell',
  'transactionControl',
  'artisan',
  'sideEffect',
] as const;

export type CodeLintRule = (typeof CODE_LINT_RULES)[number];

export type CodeLintSeverity = 'danger' | 'warning';

// beyond spec §7: a shared constant, so the core and the mock agree.
/** The table in §5.6: each rule's severity. */
export const CODE_LINT_SEVERITY: Readonly<Record<CodeLintRule, CodeLintSeverity>> = {
  truncate: 'danger',
  forceDelete: 'danger',
  rawStatement: 'danger',
  migrate: 'danger',
  schema: 'danger',
  shell: 'danger',
  transactionControl: 'warning',
  artisan: 'warning',
  sideEffect: 'warning',
};

/** Positions are 1-based; the end is exclusive. */
export interface CodeLintFinding {
  rule: CodeLintRule;
  severity: CodeLintSeverity;
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
}

const position = z.number().int().min(1);

export const CodeLintRuleSchema = z.enum(CODE_LINT_RULES);

export const CodeLintFindingSchema = z
  .object({
    rule: CodeLintRuleSchema,
    severity: z.enum(['danger', 'warning']),
    line: position,
    column: position,
    endLine: position,
    endColumn: position,
  })
  .refine((finding) => finding.severity === CODE_LINT_SEVERITY[finding.rule], {
    message: "The severity must be the rule's",
    path: ['severity'],
  });

import type { CodeLintFinding, CodeRecordedLevel, CodeWrite, RiskClass } from '@suite/contracts';

import { sha256Hex } from '#mock-core/runtime/hash';

// The safety levels on the suite ladder (query-lens design §5.13 as amended; C6a plan, Global Constraints): the
// twins of the core's approval.ts, so a run asks the same rung in the mock as in the core.

/**
 * Read-only and Dry run are `execute`, Write and Apply `write`; a danger finding in a protected environment makes any
 * of them `destructive`. Outside protected environments findings never change the class (amendment 5).
 */
export function riskClassFor(
  level: CodeRecordedLevel,
  protectedEnvironment: boolean,
  findings: readonly CodeLintFinding[],
): RiskClass {
  if (protectedEnvironment && findings.some((f) => f.severity === 'danger')) return 'destructive';
  return level === 'readOnly' || level === 'dryRun' ? 'execute' : 'write';
}

const SUMMARY_LINE_MAX = 120;
/** ApprovalRequestSchema's summary limit. */
const SUMMARY_MAX = 4000;

/**
 * What the approval shows, from facts only (no English): `<level> · <first non-blank code line>`, then
 * `· lint <rule>:<line>, …` and, for Apply, `· <operation> <table> ×<rows or ?>, …`.
 */
export function approvalSummary(input: {
  level: CodeRecordedLevel;
  code: string;
  findings: readonly CodeLintFinding[];
  writes?: readonly CodeWrite[];
}): string {
  const line =
    input.code
      .split(/\r?\n/)
      .find((l) => l.trim() !== '')
      ?.trim() ?? '';
  const parts: string[] = [input.level];
  if (line !== '')
    parts.push(line.length > SUMMARY_LINE_MAX ? `${line.slice(0, SUMMARY_LINE_MAX - 1)}…` : line);
  if (input.findings.length > 0)
    parts.push(`lint ${input.findings.map((f) => `${f.rule}:${f.line}`).join(', ')}`);
  if (input.writes?.length)
    parts.push(input.writes.map((w) => `${w.operation} ${w.table ?? '?'} ×${w.rows ?? '?'}`).join(', '));
  const summary = parts.join(' · ');
  return summary.length > SUMMARY_MAX ? `${summary.slice(0, SUMMARY_MAX - 1)}…` : summary;
}

/** What a Dry run's preview and its Apply's approval must agree on: the code, where it runs and what it wrote. */
export function previewHash(input: {
  code: string;
  targetIdentity: string;
  writes: readonly CodeWrite[];
}): Promise<string> {
  return sha256Hex(
    JSON.stringify({ applet: 'code', code: input.code, target: input.targetIdentity, writes: input.writes }),
  );
}

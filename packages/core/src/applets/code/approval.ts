import { createHash } from 'node:crypto';

import type { CodeLintFinding, CodeRecordedLevel, CodeWrite, RiskClass } from '@suite/contracts';

// Query-lens design §5.13 as amended: what a code run asks the safety ladder. The level picks the risk class; in a
// protected environment a danger finding of the lint makes it destructive. Summaries are built from facts only (level,
// code, rule ids, writes), never from English prose, so no user-facing text lives in the core.

/** How many lint findings and writes a summary lists before it counts the rest. */
const SUMMARY_ITEMS = 20;
const SUMMARY_LINE_CHARS = 120;
/** F3's limit on a summary. */
const SUMMARY_MAX_CHARS = 4000;

export function riskClassFor(
  level: CodeRecordedLevel,
  protectedEnvironment: boolean,
  findings: readonly CodeLintFinding[],
): RiskClass {
  if (protectedEnvironment && findings.some((finding) => finding.severity === 'danger')) return 'destructive';
  return level === 'write' || level === 'apply' ? 'write' : 'execute';
}

/** `items`, then `+n` for the ones past SUMMARY_ITEMS. */
function listed(items: string[]): string {
  const shown = items.slice(0, SUMMARY_ITEMS);
  return items.length > shown.length
    ? `${shown.join(', ')}, +${items.length - shown.length}`
    : shown.join(', ');
}

/**
 * `<level> · <first code line>`, then `· lint <rule>:<line>, …` when there are findings and `· <operation> <table>
 * ×<rows or ?>, …` when writes are given (an Apply, or the preview of a dry run).
 */
export function approvalSummary(input: {
  level: CodeRecordedLevel;
  code: string;
  findings: readonly CodeLintFinding[];
  writes?: readonly CodeWrite[];
}): string {
  const line = input.code
    .split(/\r\n|\r|\n/)
    .map((text) => text.trim())
    .find((text) => text !== '' && !/^<\?php$/i.test(text));
  const parts: string[] = [input.level];
  if (line !== undefined) parts.push(Array.from(line).slice(0, SUMMARY_LINE_CHARS).join(''));
  if (input.findings.length > 0)
    parts.push(`lint ${listed(input.findings.map((finding) => `${finding.rule}:${finding.line}`))}`);
  if (input.writes !== undefined && input.writes.length > 0)
    parts.push(
      listed(input.writes.map((w) => `${w.operation} ${w.table ?? '?'} ×${w.rows === null ? '?' : w.rows}`)),
    );
  return Array.from(parts.join(' · ')).slice(0, SUMMARY_MAX_CHARS).join('');
}

/** SHA-256 (lowercase hex) of canonical JSON `{ applet, code, target, writes }`: what a dry run previews. */
export function previewHash(input: {
  code: string;
  targetIdentity: string;
  writes: readonly CodeWrite[];
}): string {
  const writes = input.writes.map((w) => ({
    connection: w.connection,
    operation: w.operation,
    table: w.table,
    statements: w.statements,
    rows: w.rows,
  }));
  const payload = JSON.stringify({ applet: 'code', code: input.code, target: input.targetIdentity, writes });
  return createHash('sha256').update(payload, 'utf8').digest('hex');
}

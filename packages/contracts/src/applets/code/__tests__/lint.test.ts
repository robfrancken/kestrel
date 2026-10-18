import { describe, expect, it } from 'vitest';

import {
  CODE_LINT_RULES,
  CODE_LINT_SEVERITY,
  CodeLintFindingSchema,
  CodeLintRuleSchema,
} from '#contracts/index';

// Query-lens design §5.6: the pre-run lint's rules and findings.
describe('lint rules', () => {
  it('gives each rule the severity of the table in §5.6', () => {
    expect(CODE_LINT_SEVERITY).toEqual({
      truncate: 'danger',
      forceDelete: 'danger',
      rawStatement: 'danger',
      migrate: 'danger',
      schema: 'danger',
      shell: 'danger',
      transactionControl: 'warning',
      artisan: 'warning',
      sideEffect: 'warning',
    });
    expect(Object.keys(CODE_LINT_SEVERITY).sort()).toEqual([...CODE_LINT_RULES].sort());
    expect(CodeLintRuleSchema.safeParse('eval').success).toBe(false);
  });
});

describe('CodeLintFindingSchema', () => {
  const finding = { rule: 'truncate', severity: 'danger', line: 3, column: 5, endLine: 3, endColumn: 20 };

  it('parses a finding with 1-based positions', () => {
    expect(CodeLintFindingSchema.parse(finding)).toEqual(finding);
    const warning = { ...finding, rule: 'sideEffect', severity: 'warning', endLine: 4, endColumn: 1 };
    expect(CodeLintFindingSchema.parse(warning)).toEqual(warning);
  });

  it('rejects a severity that contradicts its rule, on the severity', () => {
    const result = CodeLintFindingSchema.safeParse({ ...finding, severity: 'warning' });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['severity']);
    expect(CodeLintFindingSchema.safeParse({ ...finding, rule: 'artisan' }).success).toBe(false);
  });

  it('rejects position 0, a fraction and an unknown rule', () => {
    for (const bad of [{ line: 0 }, { column: 0 }, { endLine: 0 }, { endColumn: 1.5 }, { rule: 'eval' }])
      expect(CodeLintFindingSchema.safeParse({ ...finding, ...bad }).success, JSON.stringify(bad)).toBe(
        false,
      );
  });
});

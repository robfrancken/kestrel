import type { CodeLintFinding, CodeWrite } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { approvalSummary, previewHash, riskClassFor } from '#core/applets/code/approval';

// Query-lens design §5.13 as amended: risk classes, approval summaries and preview hashes.

const finding = (rule: CodeLintFinding['rule'], line: number): CodeLintFinding => ({
  rule,
  severity:
    rule === 'sideEffect' || rule === 'artisan' || rule === 'transactionControl' ? 'warning' : 'danger',
  line,
  column: 1,
  endLine: line,
  endColumn: 5,
});
const write = (extra: Partial<CodeWrite> = {}): CodeWrite => ({
  connection: 'mysql',
  operation: 'delete',
  table: 'users',
  statements: 1,
  rows: 1,
  ...extra,
});

describe('riskClassFor', () => {
  it('maps each level to its class, and a danger finding in a protected environment to destructive', () => {
    const cases = [
      ['readOnly', 'execute'],
      ['dryRun', 'execute'],
      ['write', 'write'],
      ['apply', 'write'],
    ] as const;
    for (const [level, riskClass] of cases) {
      expect(riskClassFor(level, false, []), level).toBe(riskClass);
      expect(riskClassFor(level, true, []), level).toBe(riskClass);
      expect(riskClassFor(level, true, [finding('sideEffect', 1)]), level).toBe(riskClass);
      expect(riskClassFor(level, false, [finding('truncate', 1)]), level).toBe(riskClass);
      expect(riskClassFor(level, true, [finding('sideEffect', 1), finding('truncate', 2)]), level).toBe(
        'destructive',
      );
    }
  });
});

describe('approvalSummary', () => {
  it('names the level and the first code line, cut at 120 characters', () => {
    const long = `User::where('name', '${'é'.repeat(200)}')->get();`;
    const summary = approvalSummary({
      level: 'readOnly',
      code: `<?php\n\n  ${long}\nreturn 1;`,
      findings: [],
    });
    expect(summary).toBe(`readOnly · ${Array.from(long).slice(0, 120).join('')}`);
  });

  it('lists the lint findings with their lines', () => {
    expect(
      approvalSummary({
        level: 'write',
        code: 'User::truncate();',
        findings: [finding('truncate', 1), finding('shell', 3)],
      }),
    ).toBe('write · User::truncate(); · lint truncate:1, shell:3');
  });

  it('lists an Apply’s writes, with ? for unknown rows and tables', () => {
    expect(
      approvalSummary({
        level: 'apply',
        code: 'Order::query()->update([...]);',
        findings: [],
        writes: [
          write(),
          write({ operation: 'update', table: 'orders', rows: null }),
          write({ operation: 'other', table: null }),
        ],
      }),
    ).toBe('apply · Order::query()->update([...]); · delete users ×1, update orders ×?, other ? ×1');
  });

  it('counts the findings past the first 20 and stays within 4000 characters', () => {
    const findings = Array.from({ length: 25 }, (_, i) => finding('shell', i + 1));
    const summary = approvalSummary({ level: 'dryRun', code: 'x', findings });
    expect(summary).toMatch(/shell:20, \+5$/);
    const many = Array.from({ length: 30 }, (_, i) => write({ table: `t${'x'.repeat(300)}${i}` }));
    expect(approvalSummary({ level: 'apply', code: 'x', findings, writes: many }).length).toBeLessThanOrEqual(
      4000,
    );
  });

  it('is the level alone for code without a line', () => {
    expect(approvalSummary({ level: 'dryRun', code: '\n  \n', findings: [] })).toBe('dryRun');
  });
});

describe('previewHash', () => {
  const base = {
    code: 'User::find(3)->delete();',
    targetIdentity: '["server","srv_1","/var/www/shop"]',
    writes: [write()],
  };

  it('is a stable SHA-256 in lowercase hex', () => {
    expect(previewHash(base)).toMatch(/^[0-9a-f]{64}$/);
    expect(previewHash({ ...base, writes: [{ ...write() }] })).toBe(previewHash(base));
  });

  it('changes when the code, the target or a write changes', () => {
    const hashes = [
      base,
      { ...base, code: 'User::find(4)->delete();' },
      { ...base, targetIdentity: '["server","srv_2","/var/www/shop"]' },
      { ...base, writes: [write({ rows: 2 })] },
      { ...base, writes: [write({ statements: 2 })] },
      { ...base, writes: [write({ table: 'posts' })] },
      { ...base, writes: [write({ connection: 'second' })] },
      { ...base, writes: [] },
    ].map(previewHash);
    expect(new Set(hashes).size).toBe(hashes.length);
  });
});

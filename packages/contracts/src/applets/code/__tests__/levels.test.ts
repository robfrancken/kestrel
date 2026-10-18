import { describe, expect, it } from 'vitest';

import {
  CODE_APPLY_WINDOW_MS,
  CODE_RUN_LEVELS,
  CodeRecordedLevelSchema,
  CodeRunLevelSchema,
  CodeScratchpadRefSchema,
  runLevel,
} from '#contracts/index';

// Query-lens design §5.1 and §7: run levels and scratchpad references.
describe('run levels', () => {
  it('are Read-only, Dry run and Write; Apply is only ever recorded', () => {
    expect(CODE_RUN_LEVELS).toEqual(['readOnly', 'dryRun', 'write']);
    expect(CodeRunLevelSchema.safeParse('apply').success).toBe(false);
    expect(CodeRecordedLevelSchema.parse('apply')).toBe('apply');
    expect(CodeRecordedLevelSchema.parse('dryRun')).toBe('dryRun');
    expect(CodeRecordedLevelSchema.safeParse('rollback').success).toBe(false);
  });

  it('maps the old rollback flag onto the levels, and a level wins over it', () => {
    expect(runLevel({ level: 'readOnly' })).toBe('readOnly');
    expect(runLevel({ level: 'dryRun' })).toBe('dryRun');
    expect(runLevel({ level: 'write' })).toBe('write');
    expect(runLevel({ rollback: true })).toBe('dryRun');
    expect(runLevel({ rollback: false })).toBe('write');
    expect(runLevel({ level: 'write', rollback: true })).toBe('write');
    expect(runLevel({ level: 'readOnly', rollback: false })).toBe('readOnly');
  });

  it('never assumes a level when neither is given', () => {
    expect(() => runLevel({})).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
  });

  it('accepts Apply for 15 minutes after its dry run', () => {
    expect(CODE_APPLY_WINDOW_MS).toBe(900_000);
  });
});

describe('CodeScratchpadRefSchema', () => {
  it('names a personal scratchpad by id and a shared one by Project and file name', () => {
    const personal = { source: 'personal', scratchpadId: 's1' };
    const shared = { source: 'shared', projectId: 'p1', fileName: 'top-users.php' };
    expect(CodeScratchpadRefSchema.parse(personal)).toEqual(personal);
    expect(CodeScratchpadRefSchema.parse(shared)).toEqual(shared);
  });

  it('rejects a shared file name outside the shared folder, and an unknown source', () => {
    for (const fileName of ['a/b.php', '../x.php', 'x.txt'])
      expect(CodeScratchpadRefSchema.safeParse({ source: 'shared', projectId: 'p1', fileName }).success).toBe(
        false,
      );
    expect(CodeScratchpadRefSchema.safeParse({ source: 'global', scratchpadId: 's1' }).success).toBe(false);
  });
});

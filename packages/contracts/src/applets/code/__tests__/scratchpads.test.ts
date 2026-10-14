import { describe, expect, it } from 'vitest';

import {
  CodeScratchpadDraftSchema,
  CodeScratchpadPatchSchema,
  CodeScratchpadListSchema,
  SCRATCHPAD_CODE_MAX_BYTES,
  scratchpadFileName,
  SharedFileNameSchema,
} from '#contracts/index';

// Run-code design §4: personal scratchpads and the shared files in the Project folder.
const draft = {
  name: 'Top customers',
  code: 'User::first();',
  projectId: 'p1',
  environmentKey: 'production',
};

describe('scratchpadFileName', () => {
  it.each([
    ['Top customers!', 'top-customers.php'],
    ['Ärger über ÄÖÜ', 'arger-uber-aou.php'],
    ['!!!', 'scratchpad.php'],
    ['', 'scratchpad.php'],
    ['../../etc/passwd', 'etc-passwd.php'],
    ['report.php', 'report-php.php'],
    ['  a  b  ', 'a-b.php'],
  ])('names %j %j', (name, file) => expect(scratchpadFileName(name)).toBe(file));

  it('keeps names to 60 characters before the extension, without a trailing hyphen', () => {
    const file = scratchpadFileName(`${'a'.repeat(59)} b${'c'.repeat(40)}`);
    expect(file).toBe(`${'a'.repeat(59)}.php`);
    expect(scratchpadFileName('x'.repeat(100))).toBe(`${'x'.repeat(60)}.php`);
  });

  it('always produces a valid shared file name', () => {
    for (const name of ['Top customers!', '!!!', '../../etc/passwd', '名前', '-a-', '..'])
      expect(SharedFileNameSchema.safeParse(scratchpadFileName(name)).success, name).toBe(true);
  });
});

describe('SharedFileNameSchema', () => {
  it.each(['TopCustomers.php', 'a.php', 'a_b-c.1.php'])('accepts %s', (name) =>
    expect(SharedFileNameSchema.safeParse(name).success).toBe(true),
  );
  it.each(['a/b.php', 'a\\b.php', '..php', 'a..b.php', 'x.PHP', 'x.txt', '.php', '-a.php', ''])(
    'rejects %j',
    (name) => expect(SharedFileNameSchema.safeParse(name).success).toBe(false),
  );
});

describe('CodeScratchpadDraftSchema', () => {
  it('accepts a Project scratchpad and a global one, trimming the name', () => {
    expect(CodeScratchpadDraftSchema.parse({ ...draft, name: '  Top customers ' })).toEqual(draft);
    const global = { ...draft, projectId: null, environmentKey: null };
    expect(CodeScratchpadDraftSchema.parse(global)).toEqual(global);
  });

  it('rejects an environment without a Project and a malformed environment key', () => {
    expect(CodeScratchpadDraftSchema.safeParse({ ...draft, projectId: null }).success).toBe(false);
    expect(CodeScratchpadDraftSchema.safeParse({ ...draft, environmentKey: 'Prod' }).success).toBe(false);
  });

  it('rejects an empty, blank or 101-character name', () => {
    expect(CodeScratchpadDraftSchema.safeParse({ ...draft, name: 'a'.repeat(100) }).success).toBe(true);
    for (const name of ['', '   ', 'a'.repeat(101)])
      expect(CodeScratchpadDraftSchema.safeParse({ ...draft, name }).success, name).toBe(false);
  });

  it('caps code at 1 MiB counted in UTF-8 bytes', () => {
    expect(SCRATCHPAD_CODE_MAX_BYTES).toBe(1_048_576);
    const max = 'a'.repeat(SCRATCHPAD_CODE_MAX_BYTES);
    expect(CodeScratchpadDraftSchema.safeParse({ ...draft, code: max }).success).toBe(true);
    expect(CodeScratchpadDraftSchema.safeParse({ ...draft, code: `${max}a` }).success).toBe(false);
    // 'é' is two bytes: half as many characters already reach the cap.
    const wide = 'é'.repeat(SCRATCHPAD_CODE_MAX_BYTES / 2);
    expect(CodeScratchpadDraftSchema.safeParse({ ...draft, code: wide }).success).toBe(true);
    expect(CodeScratchpadDraftSchema.safeParse({ ...draft, code: `${wide}a` }).success).toBe(false);
  });
});

describe('CodeScratchpadPatchSchema', () => {
  it('checks only what is present', () => {
    expect(CodeScratchpadPatchSchema.parse({})).toEqual({});
    expect(CodeScratchpadPatchSchema.parse({ name: ' x ' })).toEqual({ name: 'x' });
    expect(CodeScratchpadPatchSchema.safeParse({ projectId: null, environmentKey: null }).success).toBe(true);
    expect(CodeScratchpadPatchSchema.safeParse({ name: ' ' }).success).toBe(false);
    expect(CodeScratchpadPatchSchema.safeParse({ projectId: null, environmentKey: 'local' }).success).toBe(
      false,
    );
    expect(CodeScratchpadPatchSchema.safeParse({ environmentKey: 'Local' }).success).toBe(false);
  });
});

describe('CodeScratchpadListSchema', () => {
  it('parses personal and shared scratchpads', () => {
    const list = {
      personal: [
        { ...draft, id: 's1', createdAt: '2026-10-13T00:00:00Z', updatedAt: '2026-10-13T00:00:00Z' },
      ],
      shared: [
        { projectId: 'p1', fileName: 'top.php', name: 'top', code: '', updatedAt: '2026-10-13T00:00:00Z' },
      ],
    };
    expect(CodeScratchpadListSchema.parse(list)).toEqual(list);
    const badShared = { ...list, shared: [{ ...list.shared[0], fileName: '../x.php' }] };
    expect(CodeScratchpadListSchema.safeParse(badShared).success).toBe(false);
  });
});

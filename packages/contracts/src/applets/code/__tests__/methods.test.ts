import { describe, expect, it } from 'vitest';

import { CODE_METHODS, CORE_METHODS, SCRATCHPAD_CODE_MAX_BYTES } from '#contracts/index';

// Run-code design §5 and §10.
describe('code.run params', () => {
  const run = CODE_METHODS['code.run'].params;

  it('accepts a global scratchpad with no folder, a local folder, and a Project environment', () => {
    expect(run.safeParse({ code: '1;', rollback: false }).success).toBe(true);
    expect(
      run.safeParse({ code: '1;', rollback: false, target: { kind: 'local', path: '/x' } }).success,
    ).toBe(true);
    const env = { code: '1;', rollback: true, scratchpadId: 's1', projectId: 'p1', environmentKey: 'local' };
    expect(run.parse(env)).toEqual(env);
    expect(
      run.safeParse({ code: '1;', rollback: false, projectId: 'p1', target: { kind: 'local', path: '/x' } })
        .success,
    ).toBe(true);
  });

  it('rejects an environment without a Project, and a Project without an environment or target', () => {
    expect(run.safeParse({ code: '1;', rollback: false, environmentKey: 'local' }).success).toBe(false);
    expect(run.safeParse({ code: '1;', rollback: false, projectId: 'p1' }).success).toBe(false);
  });

  it('rejects a relative local folder, a missing rollback flag and code over 1 MiB', () => {
    expect(
      run.safeParse({ code: '1;', rollback: false, target: { kind: 'local', path: 'relative' } }).success,
    ).toBe(false);
    expect(run.safeParse({ code: '1;' }).success).toBe(false);
    expect(run.safeParse({ code: 'a'.repeat(SCRATCHPAD_CODE_MAX_BYTES + 1), rollback: false }).success).toBe(
      false,
    );
  });
});

describe('the other code methods', () => {
  it('saves to the repository without overwriting by default', () => {
    const save = CODE_METHODS['code.scratchpads.saveToRepository'];
    expect(save.params.parse({ id: 's1' })).toEqual({ id: 's1', overwrite: false });
    expect(save.result.safeParse({ status: 'exists', path: '/p/x.php' }).success).toBe(true);
    expect(save.result.safeParse({ status: 'skipped', path: '/p/x.php' }).success).toBe(false);
  });

  it('writes a shared file only under a safe name', () => {
    const write = CODE_METHODS['code.scratchpads.writeShared'].params;
    expect(write.safeParse({ projectId: 'p1', fileName: 'top.php', code: '' }).success).toBe(true);
    expect(write.safeParse({ projectId: 'p1', fileName: '../top.php', code: '' }).success).toBe(false);
  });

  it('removes an environment entry with null settings', () => {
    const save = CODE_METHODS['code.environments.save'].params;
    expect(save.safeParse({ projectId: 'p1', environmentKey: 'local', settings: null }).success).toBe(true);
    expect(
      save.safeParse({ projectId: 'p1', environmentKey: 'local', settings: { target: 'server', path: 'x' } })
        .success,
    ).toBe(false);
  });

  it('detects for a Project or a folder, not both', () => {
    const detect = CODE_METHODS['code.detect'].params;
    expect(detect.safeParse({}).success).toBe(true);
    expect(detect.safeParse({ projectId: 'p1' }).success).toBe(true);
    expect(detect.safeParse({ path: '/x' }).success).toBe(true);
    expect(detect.safeParse({ projectId: 'p1', path: '/x' }).success).toBe(false);
  });

  it('are all in the core catalog, implemented by C2 (WP 8.2)', () => {
    for (const [name, spec] of Object.entries(CODE_METHODS)) {
      expect(name.startsWith('code.'), name).toBe(true);
      expect(spec.impl, name).toBe('8.2');
      expect(CORE_METHODS[name as keyof typeof CORE_METHODS], name).toBe(spec);
    }
  });
});

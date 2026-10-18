import { describe, expect, it } from 'vitest';

import {
  CODE_MARKDOWN_MAX_BYTES,
  CODE_METHODS,
  CORE_METHODS,
  SCRATCHPAD_CODE_MAX_BYTES,
} from '#contracts/index';

// Query-lens design §7.
const QUERY_LENS_METHODS = [
  'code.apply',
  'code.lint',
  'code.queries.inline',
  'code.history.list',
  'code.history.get',
  'code.history.remove',
  'code.history.clear',
  'code.exportMarkdown',
];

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

// Query-lens design §7: a level, or the run-code design's rollback flag, and the shared file a run belongs to.
describe('code.run levels and shared scratchpads', () => {
  const run = CODE_METHODS['code.run'].params;
  const issuePaths = (params: unknown) =>
    run.safeParse(params).error?.issues.map((issue) => issue.path) ?? [];

  it("still accepts the run-code design's rollback flag, and accepts each level", () => {
    expect(run.parse({ code: '1;', rollback: true })).toEqual({ code: '1;', rollback: true });
    for (const level of ['readOnly', 'dryRun', 'write'])
      expect(run.parse({ code: '1;', level })).toEqual({ code: '1;', level });
  });

  it('rejects both a level and the rollback flag, or neither, on the level', () => {
    expect(issuePaths({ code: '1;', level: 'write', rollback: false })).toEqual([['level']]);
    expect(issuePaths({ code: '1;' })).toEqual([['level']]);
  });

  it('rejects Apply as a level: it runs only through code.apply', () => {
    expect(run.safeParse({ code: '1;', level: 'apply' }).success).toBe(false);
  });

  it('runs a shared scratchpad of a Project by its file name', () => {
    const shared = {
      code: '1;',
      level: 'dryRun',
      projectId: 'p1',
      environmentKey: 'production',
      sharedFileName: 'top-users.php',
    };
    expect(run.parse(shared)).toEqual(shared);
  });

  it('rejects a shared file name without its Project, with a personal scratchpad, or outside the folder', () => {
    const shared = {
      code: '1;',
      level: 'write',
      projectId: 'p1',
      environmentKey: 'local',
      sharedFileName: 'a.php',
    };
    expect(issuePaths({ code: '1;', level: 'write', sharedFileName: 'a.php' })).toEqual([['sharedFileName']]);
    expect(issuePaths({ ...shared, scratchpadId: 's1' })).toEqual([['sharedFileName']]);
    expect(run.safeParse({ ...shared, sharedFileName: '../x.php' }).success).toBe(false);
  });
});

describe('the query-lens methods', () => {
  it('applies a dry run by its run id', () => {
    const apply = CODE_METHODS['code.apply'];
    expect(apply.params.parse({ runId: 'run_1' })).toEqual({ runId: 'run_1' });
    expect(apply.result.parse({ runId: 'run_2' })).toEqual({ runId: 'run_2' });
  });

  it('lints code of at most 1 MiB into findings', () => {
    const lint = CODE_METHODS['code.lint'];
    expect(lint.params.safeParse({ code: 'User::truncate();' }).success).toBe(true);
    expect(lint.params.safeParse({ code: 'a'.repeat(SCRATCHPAD_CODE_MAX_BYTES + 1) }).success).toBe(false);
    const finding = { rule: 'truncate', severity: 'danger', line: 1, column: 5, endLine: 1, endColumn: 17 };
    expect(lint.result.parse([finding])).toEqual([finding]);
  });

  it('inlines at most 1 MiB of SQL and 100 000 bindings, mapping a position when given one', () => {
    const inline = CODE_METHODS['code.queries.inline'];
    const params = { connectionId: 'c1', sql: 'select * from users where id = ?', bindings: [1] };
    expect(inline.params.parse(params)).toEqual(params);
    expect(inline.params.parse({ ...params, position: 0 })).toEqual({ ...params, position: 0 });
    for (const bad of [
      { sql: 'a'.repeat(1_048_577) },
      { sql: '€'.repeat(400_000) },
      { bindings: Array.from({ length: 100_001 }, () => null) },
      { bindings: [{ id: 1 }] },
      { position: -1 },
      { position: 1.5 },
    ])
      expect(inline.params.safeParse({ ...params, ...bad }).success).toBe(false);
    expect(
      inline.params.safeParse({ ...params, bindings: Array.from({ length: 100_000 }, () => 1) }).success,
    ).toBe(true);
    const done = { sql: 'select * from users where id = 1', inlined: true, position: 12 };
    expect(inline.result.parse(done)).toEqual(done);
    const failed = { sql: params.sql, inlined: false, reason: 'namedPlaceholders' };
    expect(inline.result.parse(failed)).toEqual(failed);
    expect(inline.result.safeParse({ sql: params.sql, inlined: false }).success).toBe(false);
    expect(inline.result.safeParse({ ...failed, reason: 'tooLong' }).success).toBe(false);
  });

  it("lists a scratchpad's history 20 runs at a time by default, at most 100", () => {
    const list = CODE_METHODS['code.history.list'].params;
    const scratchpad = { source: 'shared', projectId: 'p1', fileName: 'users.php' };
    expect(list.parse({ scratchpad })).toEqual({ scratchpad, limit: 20 });
    expect(list.parse({ scratchpad, before: 'cursor', limit: 100 })).toEqual({
      scratchpad,
      before: 'cursor',
      limit: 100,
    });
    for (const limit of [0, 101, 1.5]) expect(list.safeParse({ scratchpad, limit }).success).toBe(false);
    expect(list.safeParse({ scratchpad: { source: 'personal' } }).success).toBe(false);
    expect(CODE_METHODS['code.history.list'].result.parse({ runs: [], next: null })).toEqual({
      runs: [],
      next: null,
    });
  });

  it('gets and removes a run by id, and clears a scratchpad', () => {
    expect(CODE_METHODS['code.history.get'].params.parse({ runId: 'run_1' })).toEqual({ runId: 'run_1' });
    expect(CODE_METHODS['code.history.remove'].params.parse({ runId: 'run_1' })).toEqual({ runId: 'run_1' });
    const clear = CODE_METHODS['code.history.clear'].params;
    expect(clear.safeParse({ scratchpad: { source: 'personal', scratchpadId: 's1' } }).success).toBe(true);
    expect(clear.safeParse({}).success).toBe(false);
  });

  it('exports at most 5 MiB of Markdown to an absolute .md path', () => {
    const exportMarkdown = CODE_METHODS['code.exportMarkdown'].params;
    for (const path of ['/tmp/run.md', 'C:\\runs\\Run.MD'])
      expect(exportMarkdown.safeParse({ path, markdown: '# Run' }).success, path).toBe(true);
    for (const path of ['run.md', 'notes.txt', '/tmp/notes.txt'])
      expect(exportMarkdown.safeParse({ path, markdown: '# Run' }).success, path).toBe(false);
    const big = '€'.repeat(Math.ceil(CODE_MARKDOWN_MAX_BYTES / 3) + 1);
    expect(exportMarkdown.safeParse({ path: '/tmp/run.md', markdown: big }).success).toBe(false);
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

  it('are all in the core catalog: the run-code ones implemented by C2 (WP 8.2), the query-lens ones by C6 (WP 8.6)', () => {
    for (const [name, spec] of Object.entries(CODE_METHODS)) {
      expect(name.startsWith('code.'), name).toBe(true);
      expect(spec.impl, name).toBe(QUERY_LENS_METHODS.includes(name) ? '8.6' : '8.2');
      expect(CORE_METHODS[name as keyof typeof CORE_METHODS], name).toBe(spec);
    }
  });
});

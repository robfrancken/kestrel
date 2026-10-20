import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { APPLET_ID_PATTERN, HANDOFF_CATALOGUE, HandoffEnvelopeSchema, handoffSpec } from '../index';
import { HANDOFF_SAMPLES } from './handoff-samples';

// Suite principles and shell design §5.1 and §5.3: the hand-off commands and their payloads.

const specs = Object.entries(HANDOFF_CATALOGUE);

describe('the hand-off catalogue (§5.3)', () => {
  it('has a sample for every entry, and every sample parses', () => {
    expect(Object.keys(HANDOFF_SAMPLES).sort()).toEqual(Object.keys(HANDOFF_CATALOGUE).sort());
    for (const [id, spec] of specs)
      expect(spec.payload.safeParse(HANDOFF_SAMPLES[id]).success, id).toBe(true);
  });

  it('keys every entry by its command id, which starts with its applet', () => {
    for (const [id, spec] of specs) {
      expect(spec.commandId, id).toBe(id);
      expect(id.startsWith(`${spec.applet}.`), id).toBe(true);
      expect(spec.applet === 'shell' || APPLET_ID_PATTERN.test(spec.applet), id).toBe(true);
      expect(id.slice(spec.applet.length + 1), id).toMatch(/^[a-z][A-Za-z0-9]*$/);
    }
  });

  it('covers all twelve workflows', () => {
    const covered = new Set(specs.flatMap(([, spec]) => spec.workflows));
    expect([...covered].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });

  it('has strict payloads: an unknown key is rejected', () => {
    for (const [id, spec] of specs) {
      const sample = HANDOFF_SAMPLES[id] as Record<string, unknown>;
      expect(spec.payload.safeParse({ ...sample, extra: 1 }).success, id).toBe(false);
    }
  });

  it('keeps every path-taking command and the run-reading ones off the link allowlist', () => {
    for (const [id, spec] of specs) {
      const keys = Object.keys(HANDOFF_SAMPLES[id] as object);
      if (keys.some((key) => /path|root/i.test(key))) expect(spec.link, id).toBe(false);
    }
    for (const id of [
      'shell.openInEditor',
      'sites.openProject',
      'code.explainInDatabase',
      'code.openFailingSql',
      'database.inspectRowAsModel',
      'database.fixThroughApp',
      'database.createConnectionFromEnv',
      'deploy.runSmokeChecks',
      'database.cloneTables',
    ])
      expect(handoffSpec(id)?.link, id).toBe(false);
  });

  it('marks the entries whose applets have no spec yet as provisional', () => {
    const provisional = specs.filter(([, spec]) => spec.provisional).map(([id]) => id);
    for (const id of provisional) expect(id.startsWith('code.') || id.startsWith('shell.'), id).toBe(false);
    for (const id of [
      'database.openSqlWithPlan',
      'code.newScratchpad',
      'database.openConnection',
      'shell.openTimeline',
      'deploy.deploy',
      'deploy.openDeploy',
      'deploy.previewMigrations',
      'deploy.openFailedDeploy',
    ])
      expect(handoffSpec(id)?.provisional, id).toBe(false);
    for (const id of [
      'sites.openProject',
      'database.openSqlReview',
      'database.cloneTables',
      'review.approvalFor',
      'deploy.runSmokeChecks',
    ])
      expect(handoffSpec(id)?.provisional, id).toBe(true);
  });

  it('names a database connection as the target the SQL hand-offs resolve', () => {
    for (const id of [
      'database.openSqlWithPlan',
      'database.openSqlAtError',
      'database.openSqlReview',
      'database.openConnection',
    ])
      expect(handoffSpec(id)?.target, id).toEqual({ applet: 'database', kind: 'connection' });
  });

  it('bounds SQL, code and bindings', () => {
    const plan = handoffSpec('database.openSqlWithPlan')!.payload;
    expect(plan.safeParse({ sql: 'x'.repeat(1024 * 1024 + 1), bindings: [], mode: 'plan' }).success).toBe(
      false,
    );
    expect(plan.safeParse({ sql: 'select 1', bindings: Array(1001).fill(1), mode: 'plan' }).success).toBe(
      false,
    );
    expect(plan.safeParse({ sql: 'select 1', bindings: [{ a: 1 }], mode: 'plan' }).success).toBe(false);
    expect(plan.safeParse({ sql: 'select 1', bindings: [], mode: 'run' }).success).toBe(false);
    const scratchpad = handoffSpec('code.newScratchpad')!.payload;
    expect(scratchpad.safeParse({ code: 'x'.repeat(1024 * 1024 + 1) }).success).toBe(false);
    expect(scratchpad.safeParse({ level: 'yolo' }).success).toBe(false);
    const editor = handoffSpec('shell.openInEditor')!.payload;
    expect(editor.safeParse({ path: 'a.php', line: 0 }).success).toBe(false);
    expect(handoffSpec('database.compareSchemas')!.payload.safeParse({ environments: ['a'] }).success).toBe(
      false,
    );
  });

  it('returns null for an unknown command, including prototype names', () => {
    for (const id of ['database.nope', 'constructor', '__proto__', 'toString', 'hasOwnProperty'])
      expect(handoffSpec(id), id).toBeNull();
  });
});

describe('the hand-off envelope (§5.1)', () => {
  const schema = HandoffEnvelopeSchema(z.strictObject({ deployId: z.string() }));

  it('carries optional ids and the payload, and nothing else', () => {
    expect(schema.parse({ payload: { deployId: 'd1' } })).toEqual({ payload: { deployId: 'd1' } });
    const full = {
      projectId: 'p1',
      environmentKey: 'production',
      targetId: 't1',
      payload: { deployId: 'd1' },
    };
    expect(schema.parse(full)).toEqual(full);
    expect(schema.safeParse({ ...full, password: 'x' }).success).toBe(false);
    expect(schema.safeParse({ payload: { deployId: 1 } }).success).toBe(false);
  });
});

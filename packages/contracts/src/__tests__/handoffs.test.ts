import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  APPLET_ID_PATTERN,
  HANDOFF_CATALOGUE,
  HandoffEnvelopeSchema,
  handoffSpec,
  SITE_VIEW_TABS,
} from '../index';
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
      'database.cloneTables',
      'database.openSnapshotDiff',
      // WP 14.14a: it opens what a finding holds, so never from a link.
      'review.openFinding',
      'sites.resetBranchDatabase',
      // It carries SQL, and a link must never put SQL on screen under "This SQL runs on deploy" (deploy Phase 2 plan
      // §1.2 edit 6): the link form is deploy.previewMigrations.
      'database.openSqlReview',
    ])
      expect(handoffSpec(id)?.link, id).toBe(false);
    expect(handoffSpec('deploy.openServer')?.link).toBe(true);
    // Deploy Phase 4 plan §3.1.2: it opens the smoke checks with their Run button and runs nothing on arrival.
    expect(handoffSpec('deploy.runSmokeChecks')?.link).toBe(true);
    const server = handoffSpec('deploy.openServer')!.payload;
    expect(server.safeParse({ serverId: 's1', jobId: 'job-1' }).success).toBe(true);
    expect(server.safeParse({ serverId: 's1', jobId: '../x' }).success).toBe(false);
    // Deploy Phase 3 plan §3.3: provisioning notifications open the Server page at the run.
    expect(server.safeParse({ serverId: 's1', provisionId: 'prov_1' }).success).toBe(true);
    expect(server.safeParse({ serverId: 's1', provisionId: '../x' }).success).toBe(false);
    expect(server.safeParse({}).success).toBe(false);
    // Monitor applet design §4.14 (2.58.0): a finding's Fix opens the Provision tab with a module set.
    expect(server.safeParse({ serverId: 's1', fix: 'unattendedUpgrades' }).success).toBe(true);
    expect(server.safeParse({ serverId: 's1', fix: 'rm -rf' }).success).toBe(false);
  });

  it('opens a watched server, an alert, an error group, a finding and the dependencies from links, and acts on none (monitor §4.13)', () => {
    for (const id of [
      'monitor.openServer',
      'monitor.openAlert',
      'monitor.openErrorGroup',
      'monitor.openVulnerability',
      'monitor.openDependencies',
    ]) {
      expect(handoffSpec(id)?.link, id).toBe(true);
      expect(handoffSpec(id)?.provisional, id).toBe(false);
    }
    const server = handoffSpec('monitor.openServer')!.payload;
    expect(server.safeParse({ serverId: 's1' }).success).toBe(true);
    // Phase 2 (2.59.0) adds the Security tab.
    expect(server.safeParse({ serverId: 's1', tab: 'security' }).success).toBe(true);
    expect(server.safeParse({ serverId: 's1', tab: 'vulns' }).success).toBe(false);
    expect(handoffSpec('monitor.openDependencies')!.payload.safeParse({ projectId: 'p1' }).success).toBe(
      false,
    );
    expect(server.safeParse({ serverId: '' }).success).toBe(false);
    expect(handoffSpec('monitor.openAlert')!.payload.safeParse({ alertId: 'a'.repeat(257) }).success).toBe(
      false,
    );
  });

  it('marks the entries whose applets have no spec yet as provisional', () => {
    const provisional = specs.filter(([, spec]) => spec.provisional).map(([id]) => id);
    // The sites spec finalised its entries in WP 13.1 (local sites design §4.2).
    for (const id of provisional)
      expect(
        ['code.', 'shell.', 'sites.'].some((prefix) => id.startsWith(prefix)),
        id,
      ).toBe(false);
    for (const id of [
      'database.openSqlWithPlan',
      'code.newScratchpad',
      'database.openConnection',
      'shell.openTimeline',
      'review.testPullRequest',
      'deploy.deploy',
      'deploy.openDeploy',
      'deploy.previewMigrations',
      'deploy.openFailedDeploy',
      'deploy.openServer',
      // Deploy Phase 2 plan §1.2 edit 6: deploy's contract finalises it.
      'database.openSqlReview',
      // Review Phase 2 plan §6.6: review's contract finalises it, with a commit or a branch.
      'review.approvalFor',
      // 2.84.0: a Project's `.env` fills {applet.database}'s connection form, from the envelope's Project.
      'database.createConnectionFromEnv',
    ])
      expect(handoffSpec(id)?.provisional, id).toBe(false);
    // Capture and snapshot design §16.4 (2.34.0): masking has its design, so the clone is final; and 14.14a's contract
    // (2.35.0) finalises the finding's.
    // and deploy Phase 4's (2.36.0) the smoke checks'.
    for (const id of [
      'database.cloneTables',
      'database.openSnapshotDiff',
      'review.openFinding',
      'deploy.runSmokeChecks',
    ])
      expect(handoffSpec(id)?.provisional, id).toBe(false);
  });

  it('clones tables masked by the project file’s rules, and opens a step diff by id (§16.4)', () => {
    const clone = handoffSpec('database.cloneTables')!;
    expect(clone.link).toBe(false);
    expect(clone.workflows).toEqual([11]);
    expect(clone.payload.safeParse({ fromEnv: 'staging', toEnv: 'local', tables: ['orders'] }).success).toBe(
      false,
    );
    expect(
      clone.payload.safeParse({ fromEnv: 'staging', toEnv: 'local', tables: ['orders'], masking: 'none' })
        .success,
    ).toBe(false);
    expect(
      clone.payload.safeParse({
        fromEnv: 'staging',
        toEnv: 'local',
        tables: ['o'.repeat(257)],
        masking: 'project',
      }).success,
    ).toBe(false);
    const diff = handoffSpec('database.openSnapshotDiff')!;
    expect(diff.link).toBe(false);
    expect(diff.workflows).toEqual([7]);
    expect(diff.payload.safeParse({ diffId: '0192f3a4-7b2c-4d4e-8f90-1a2b3c4d5e6f' }).success).toBe(true);
    for (const diffId of ['', '../x', 'D1'])
      expect(diff.payload.safeParse({ diffId }).success, diffId).toBe(false);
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

  it("resolves sites.openSite's target as a site, and keeps run branch's payload to a branch, a ref and a pull request", () => {
    expect(handoffSpec('sites.openSite')?.target).toEqual({ applet: 'sites', kind: 'site' });
    expect(handoffSpec('sites.resetBranchDatabase')?.target).toBeNull();
    const run = handoffSpec('sites.runBranch')!.payload;
    expect(run.safeParse({ branch: 'feature/checkout' }).success).toBe(true);
    for (const branch of ['', '-x', '--upload-pack=evil', 'a b', 'a\nb', 'x'.repeat(257)])
      expect(run.safeParse({ branch }).success, branch).toBe(false);
    expect(run.safeParse({ branch: 'pr-1', remoteRef: '--output=/tmp/x' }).success).toBe(false);
    expect(run.safeParse({ branch: 'pr-1', remoteRef: '+refs/pull/1/head:refs/heads/release' }).success).toBe(
      false,
    );
    expect(run.safeParse({ branch: 'a..b' }).success).toBe(false);
    expect(
      run.safeParse({ branch: 'pr-1', pullRequest: { number: 1, author: 'dependabot[bot]', fork: false } })
        .success,
    ).toBe(true);
    const headSha = '0123456789abcdef0123456789abcdef01234567';
    expect(
      run.safeParse({ branch: 'pr-1', pullRequest: { number: 1, author: 'bob', fork: true, headSha } })
        .success,
    ).toBe(true);
    for (const pullRequest of [
      { number: 0, author: 'bob', fork: true },
      { number: 1, author: '@bob', fork: true },
      { number: 1, author: 'bob', fork: 'yes' },
      { number: 1, author: 'bob', fork: true, title: 'x' },
      { number: 1, author: 'bob', fork: true, headSha: 'HEAD' },
    ])
      expect(run.safeParse({ branch: 'pr-1', pullRequest }).success, JSON.stringify(pullRequest)).toBe(false);
  });

  it('opens sites.openSite at a named site, which skips the target step, and a view tab, both optional (2.51.0)', () => {
    expect(handoffSpec('sites.openSite')?.payloadTarget).toBe('siteId');
    for (const [id, spec] of specs) if (id !== 'sites.openSite') expect(spec.payloadTarget, id).toBeNull();
    const open = handoffSpec('sites.openSite')!.payload;
    expect(open.safeParse({}).success).toBe(true);
    expect(open.safeParse({ tab: 'logs' }).success).toBe(true);
    for (const tab of SITE_VIEW_TABS) expect(open.safeParse({ siteId: 's1', tab }).success, tab).toBe(true);
    for (const tab of ['', 'Logs', 'shell', 'logs '])
      expect(open.safeParse({ tab }).success, tab).toBe(false);
    for (const siteId of ['', 'x'.repeat(65), 7, null])
      expect(open.safeParse({ siteId }).success).toBe(false);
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
    // Local sites design §6.3 and §9.4 (2.28.0): a branch site to tinker in, a database to open.
    expect(scratchpad.safeParse({ siteId: 's1', name: 'Tinker: feature-x' }).success).toBe(true);
    expect(scratchpad.safeParse({ siteId: '' }).success).toBe(false);
    expect(scratchpad.safeParse({ siteId: 's'.repeat(65) }).success).toBe(false);
    const open = handoffSpec('database.openConnection')!.payload;
    expect(open.safeParse({ database: 'shop_feature_x' }).success).toBe(true);
    expect(open.safeParse({}).success).toBe(true);
    for (const database of ['', 'x'.repeat(129), 7, 'shop\nx', 'shop\0', 'shop\x7f', '\tshop'])
      expect(open.safeParse({ database }).success, String(database)).toBe(false);
    const editor = handoffSpec('shell.openInEditor')!.payload;
    expect(editor.safeParse({ path: 'a.php', line: 0 }).success).toBe(false);
    expect(handoffSpec('database.compareSchemas')!.payload.safeParse({ environments: ['a'] }).success).toBe(
      false,
    );
  });

  it("takes review.approvalFor's commit or branch, at least one (review Phase 2 plan §6.6)", () => {
    const approval = handoffSpec('review.approvalFor')!.payload;
    const sha = 'a'.repeat(40);
    expect(approval.safeParse({ sha }).success).toBe(true);
    expect(approval.safeParse({ branch: 'main' }).success).toBe(true);
    expect(approval.safeParse({ branch: 'main', sha }).success).toBe(true);
    expect(approval.safeParse({}).success).toBe(false);
    // Review Phase 3 plan §3.4: the range since the commit live on the environment.
    expect(approval.safeParse({ sha, since: 'b'.repeat(40) }).success).toBe(true);
    expect(approval.safeParse({ since: 'b'.repeat(40) }).success).toBe(false);
    expect(approval.safeParse({ sha, since: null }).success).toBe(true);
    for (const bad of [
      { sha, since: 'main' },
      { sha: 'abc' },
      { sha: 'A'.repeat(40) },
      { branch: '--upload-pack=x' },
      { branch: 'a..b' },
    ])
      expect(approval.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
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

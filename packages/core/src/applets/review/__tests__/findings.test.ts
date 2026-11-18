import {
  EVIDENCE_TOTAL_MAX_BYTES,
  FINDING_ISSUE_TITLE_MAX,
  FINDING_MAX_BYTES,
  FINDING_REQUESTS_MAX,
  FINDING_TITLE_MAX,
  FINDINGS_PER_SESSION_MAX,
  PREVIEW_TTL_MS,
  ReviewFindingSchema,
  type CapturedRequest,
  type RowsDiff,
} from '@suite/contracts';
import { v7 as uuidv7 } from 'uuid';
import { describe, expect, it, vi } from 'vitest';

import { createJobManager } from '#core/jobs';
import { silentLogger } from '#core/server/logger';
import type { OriginPort } from '#core/services';
import type { ReviewEvidenceRow } from '#core/store/types';
import type { RowsOptions } from '#core/snapshots/rows/take';
import { copyRecords, jsonBytes } from '../findings/records';
import { createFindings, type FindingsDeps } from '../findings/service';
import { snapshotJob } from '../findings/snapshot';
import { findingIssueTitle } from '../findings/text';
import { testerLine } from '../markdown';
import { captureRow, findingRow, harness, sha } from './fakes';

// WP 14.14a (REVIEW-26): findings with server-side evidence. A finding copies its step's records from capture (parsed
// again, its own site's only, oldest first, at most 200 and 16 MiB, what was left out counted) and its step diff (a
// snapshot when the step began, another when it is filed, both as cancellable jobs), and keeps them under the
// evidence's retention. It posts as a comment or an issue only after a preview whose hash the post names; the posted
// text carries counts and the tester's words made inert, never a URL, a path, SQL, a log line, a body or a row value.

const app: OriginPort = { id: 'app', windowId: 'w-app' };
const SECRET_PATH = '/refunds/9f1e-secret-path';
const SECRET_LOG = 'Refund failed for card 4242';
const SECRET_BODY = 'the body says hunter2';
const SECRET_ROW = 'alice@example.com';
const SECRET_URL = 'http://pr-128.shop.localhost:8180/orders?token=…';

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const ZWNJ = '\u200c';

const screenshot = (session: { id: string; testedSha: string }, stepId: string): ReviewEvidenceRow => ({
  id: uuidv7(),
  sessionId: session.id,
  stepId,
  mime: 'image/png',
  bytes: 10,
  width: 1,
  height: 1,
  sha: session.testedSha,
  sha256: '0'.repeat(64),
  createdAt: '2026-10-21T10:00:00.000Z',
});

function world(options: { estimate?: number | null; database?: boolean } = {}) {
  const h = harness();
  const site = h.store.sites.insert({
    name: 'shop · feature',
    slug: 'feature-shop',
    rootPath: '/work/shop-feature',
    projectId: null,
    environmentKey: null,
    phpSetting: '',
    processes: {},
    branch: {
      name: 'feature',
      slug: 'feature',
      ref: 'feature',
      head: { sha: sha('a'), subject: 'Work', fetchedAt: null },
      mainSiteId: 'main',
      worktreePath: '/work/shop-feature',
      database:
        options.database === false
          ? null
          : {
              engine: 'postgres',
              name: 'shop_feature',
              connectionId: 'conn-1',
              file: null,
              createdBy: 'sites',
            },
      run: null,
    },
  });

  const request = (n: number, patch: Partial<CapturedRequest> = {}): CapturedRequest => ({
    requestId: `r_${uuidv7().replaceAll('-', '')}`,
    siteId: site.id,
    via: 'router',
    method: 'POST',
    path: SECRET_PATH,
    status: 500,
    startedAt: new Date(Date.parse('2026-10-21T10:00:00.000Z') + n * 1000).toISOString(),
    ms: 12,
    asset: false,
    app: true,
    counts: { queries: 2, slow: 0, logs: 1, errors: 1, mail: 0, jobs: 0 },
    visitor: null,
    query: [],
    request: { headers: [], body: null },
    response: { headers: [], body: { type: 'text/html', bytes: 21, text: SECRET_BODY, truncated: false } },
    route: null,
    queries: [],
    logs: [
      { level: 'error', message: SECRET_LOG, context: null, channel: null, at: '2026-10-21T10:00:00.000Z' },
    ],
    exceptions: [{ class: 'RuntimeException', message: SECRET_LOG, file: null, line: null, trace: [] }],
    mail: [],
    jobs: [],
    approximate: false,
    truncated: { body: false, queries: false, logs: false },
    ...patch,
  });

  const capture = {
    answer: { requests: [] as CapturedRequest[], truncated: false, invalid: 0 },
    queries: [] as unknown[],
    forFinding: vi.fn(async (query: unknown) => {
      capture.queries.push(query);
      return Promise.resolve(structuredClone(capture.answer));
    }),
  };

  const diff = (): RowsDiff => ({
    id: uuidv7(),
    tables: [
      {
        name: 'refunds',
        inserted: [{ id: 7, email: SECRET_ROW }],
        updated: [],
        deleted: [],
        omitted: 0,
        keyless: false,
      },
    ],
    omittedTables: 0,
  });
  const snapshots = {
    /** While set, a snapshot waits for it (or its job's cancel). */
    hold: null as Promise<void> | null,
    taken: [] as string[],
    estimate: vi.fn(() => Promise.resolve(options.estimate === undefined ? 12_000_000 : options.estimate)),
    async rows(
      _target: unknown,
      _origin: OriginPort,
      signal: AbortSignal,
      opts?: Omit<RowsOptions, 'maxBytes'>,
    ) {
      opts?.onProgress?.({ tables: 1, of: 2, rows: 3 });
      if (snapshots.hold)
        await Promise.race([
          snapshots.hold,
          new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason as Error))),
        ]);
      signal.throwIfAborted();
      opts?.onProgress?.({ tables: 2, of: 2, rows: 5 });
      const snapshotId = uuidv7();
      snapshots.taken.push(snapshotId);
      return { snapshotId };
    },
    diff: vi.fn<(before: string, after: string, signal: AbortSignal) => Promise<RowsDiff>>(() =>
      Promise.resolve(diff()),
    ),
    discard: vi.fn<(snapshotId: string) => Promise<void>>(() => Promise.resolve()),
  };

  const jobs = createJobManager({
    connections: { closeSession: () => Promise.resolve() } as never,
    events: { broadcast() {}, toOrigin() {} },
    logger: silentLogger,
  });
  const changes: unknown[] = [];
  const deps: FindingsDeps = {
    store: h.store,
    session: (sessionId) => h.service.sessions.live(sessionId),
    accounts: h.accounts,
    hosting: (kind) => (kind === 'gitlab' ? h.gitlab : h.github),
    capture,
    snapshots,
    jobs,
    emit: (change) => changes.push(change),
    logger: silentLogger,
    now: () => h.clock.now,
    newId: () => uuidv7(),
  };
  const findings = createFindings(deps);

  async function start(target: 'site' | 'url' = 'site') {
    const session = await h.service.sessions.start(
      {
        repository: { host: 'github.com', owner: 'acme', name: 'shop' },
        number: 128,
        checklist: { kind: 'builtIn' },
      },
      h.signal,
    );
    h.service.sessions.update(session.id, {
      target:
        target === 'site'
          ? { kind: 'site', branch: 'feature', siteId: site.id }
          : { kind: 'url', url: 'http://pr-128.shop.localhost:8180/orders?token=abc' },
    });
    return { session, stepId: session.steps[0]!.id, other: session.steps[1]!.id };
  }

  /** Waits until the session's step snapshot is no longer being taken. */
  const settled = async (sessionId: string) =>
    vi.waitFor(async () => {
      expect((await findings.tracking(sessionId, app, h.signal)).step?.state).not.toBe('snapshotting');
    });

  return { h, site, request, capture, snapshots, jobs, changes, findings, start, settled, diff };
}

describe('filing a finding (WP 14.14a)', () => {
  it('bundles the step’s screenshot, capture and the site’s records of its requests, oldest first', async () => {
    const w = world();
    const { session, stepId } = await w.start();
    const [first, second] = [w.request(1), w.request(2)];
    const shot = screenshot(session, stepId);
    w.h.store.reviewEvidence.insert(shot);
    const capture = captureRow(session, stepId, {
      id: uuidv7(),
      evidenceId: shot.id,
      url: SECRET_URL,
      network: [second, first].map((r) => ({
        method: 'POST',
        url: SECRET_URL,
        type: 'fetch',
        status: 500,
        mime: null,
        bytes: null,
        ms: 1,
        failed: null,
        blocked: false,
        requestId: r.requestId,
      })),
    });
    w.h.store.reviewCaptures.insert(capture);
    // Another site's record, and one capture couldn't read, are left out and counted.
    w.capture.answer = {
      requests: [second, w.request(3, { siteId: 'another-site' }), first],
      truncated: false,
      invalid: 1,
    };

    const finding = await w.findings.create(
      { sessionId: session.id, stepId, title: 'Refunding fails', description: 'Twice.' },
      app,
      w.h.signal,
    );
    expect(ReviewFindingSchema.safeParse(finding).success).toBe(true);
    expect(w.capture.queries).toEqual([
      { siteId: w.site.id, requestIds: [second.requestId, first.requestId] },
    ]);
    expect(finding).toMatchObject({
      sessionId: session.id,
      stepId,
      sha: session.testedSha,
      title: 'Refunding fails',
      description: 'Twice.',
      url: SECRET_URL,
      evidenceId: shot.id,
      captureId: capture.id,
      siteId: w.site.id,
      requestsOmitted: 0,
      requestsInvalid: 2,
      posted: [],
    });
    expect(finding.requests.map((r) => r.requestId)).toEqual([first.requestId, second.requestId]);
    expect(w.findings.get(finding.id)).toEqual(finding);
    expect(w.findings.list(session.id)).toEqual([
      expect.objectContaining({
        id: finding.id,
        screenshot: true,
        capture: true,
        counts: { requests: 2, queries: 0, exceptions: 2, logs: 2, mail: 0, jobs: 0, tables: 0, rows: 0 },
      }),
    ]);
    expect(w.changes).toContainEqual({ sessionId: session.id, findingId: finding.id, reason: 'created' });
    // Its bytes count toward the evidence total.
    expect(w.h.store.reviewFindings.totalBytes()).toBeGreaterThan(0);
  });

  it('reads the step’s time window when no capture names its requests, and none without a site', async () => {
    const w = world();
    const { session, stepId } = await w.start();
    w.h.clock.now = new Date('2026-10-21T10:05:00.000Z');
    await w.findings.stepStarted(session.id, stepId, app, w.h.signal);
    w.h.clock.now = new Date('2026-10-21T10:07:00.000Z');
    w.capture.answer = { requests: [w.request(1)], truncated: true, invalid: 0 };
    const finding = await w.findings.create({ sessionId: session.id, stepId, title: 'x' }, app, w.h.signal);
    expect(w.capture.queries).toEqual([
      { siteId: w.site.id, since: '2026-10-21T10:05:00.000Z', until: '2026-10-21T10:07:00.000Z' },
    ]);
    // More matched than capture copied: at least one was left out.
    expect(finding.requestsOmitted).toBe(1);

    const u = world();
    const url = await u.start('url');
    const plain = await u.findings.create(
      { sessionId: url.session.id, stepId: url.stepId, title: 'x' },
      app,
      u.h.signal,
    );
    expect(u.capture.forFinding).not.toHaveBeenCalled();
    expect(plain).toMatchObject({
      siteId: null,
      requests: [],
      diff: null,
      diffState: 'noDatabase',
      url: null,
    });
  });

  it('leaves out the newest records past 16 MiB, and counts them', async () => {
    const w = world();
    const { session, stepId } = await w.start();
    const text = 'x'.repeat(200_000);
    const heavy = (n: number) =>
      w.request(n, {
        response: { headers: [], body: { type: 'text/plain', bytes: text.length, text, truncated: true } },
      });
    const count = Math.ceil(FINDING_MAX_BYTES / text.length) + 5;
    expect(count).toBeLessThanOrEqual(FINDING_REQUESTS_MAX);
    w.capture.answer = {
      requests: Array.from({ length: count }, (_, n) => heavy(n)),
      truncated: false,
      invalid: 0,
    };
    // The step's time window names its records.
    await w.findings.stepStarted(session.id, stepId, app, w.h.signal);
    const finding = await w.findings.create({ sessionId: session.id, stepId, title: 'x' }, app, w.h.signal);
    expect(finding.requestsOmitted).toBeGreaterThan(0);
    expect(finding.requests.length + finding.requestsOmitted).toBe(count);
    // The oldest are kept.
    expect(finding.requests[0]!.startedAt).toBe(w.capture.answer.requests[0]!.startedAt);
    expect(ReviewFindingSchema.safeParse(finding).success).toBe(true);
    expect(w.h.store.reviewFindings.get(finding.id)!.bytes).toBeLessThanOrEqual(FINDING_MAX_BYTES);

    // Sized while they're copied, oldest first, so 200 records of 4 MiB never reach the finding whole (security
    // review of #393).
    w.capture.answer.requests.reverse();
    const copied = await copyRecords(
      w.capture,
      { siteId: w.site.id, since: '2026-10-21T10:00:00.000Z', until: '2026-10-21T11:00:00.000Z' },
      w.h.signal,
    );
    expect(copied.requests.reduce((total, r) => total + jsonBytes(r) + 1, 0)).toBeLessThanOrEqual(
      FINDING_MAX_BYTES,
    );
    expect(copied.requests.length + copied.omitted).toBe(count);
    expect(copied.requests[0]!.startedAt).toBe(w.capture.answer.requests.at(-1)!.startedAt);
  });

  it('refuses past 50 a session, on a session started over, past the evidence total, and another session’s screenshot', async () => {
    const w = world();
    const { session, stepId } = await w.start();
    for (let n = 0; n < FINDINGS_PER_SESSION_MAX; n++)
      w.h.store.reviewFindings.insert(findingRow(session, stepId, { id: uuidv7() }));
    await expect(
      w.findings.create({ sessionId: session.id, stepId, title: 'x' }, app, w.h.signal),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'tooMany' } });

    const v = world();
    const fresh = await v.start();
    v.h.store.reviewFindings.insert(
      findingRow(fresh.session, fresh.stepId, { id: uuidv7(), bytes: EVIDENCE_TOTAL_MAX_BYTES }),
    );
    await expect(
      v.findings.create({ sessionId: fresh.session.id, stepId: fresh.stepId, title: 'x' }, app, v.h.signal),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'storageFull' } });
    await expect(
      v.findings.create({ sessionId: fresh.session.id, stepId: 'no-such-step', title: 'x' }, app, v.h.signal),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      v.findings.create(
        { sessionId: fresh.session.id, stepId: fresh.stepId, title: 'x', evidenceId: uuidv7() },
        app,
        v.h.signal,
      ),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    const restarted = await v.h.service.sessions.start(
      {
        repository: { host: 'github.com', owner: 'acme', name: 'shop' },
        number: 128,
        checklist: { kind: 'builtIn' },
        restart: true,
      },
      v.h.signal,
    );
    expect(restarted.id).not.toBe(fresh.session.id);
    await expect(
      v.findings.create({ sessionId: fresh.session.id, stepId: fresh.stepId, title: 'x' }, app, v.h.signal),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'superseded' } });
  });

  it('removes a finding, and answers NOT_FOUND for one gone', async () => {
    const w = world();
    const { session, stepId } = await w.start();
    const finding = await w.findings.create({ sessionId: session.id, stepId, title: 'x' }, app, w.h.signal);
    w.findings.remove(finding.id);
    expect(() => w.findings.get(finding.id)).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
    expect(() => w.findings.remove(finding.id)).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
    expect(w.changes).toContainEqual({ sessionId: session.id, findingId: finding.id, reason: 'removed' });
    expect(() => w.findings.list('no-such-session')).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
  });
});

describe('tracking database changes (WP 14.14a)', () => {
  it('is on by default for a branch database of 64 MB or less, off past it, and unavailable without one', async () => {
    const w = world();
    const { session } = await w.start();
    expect(await w.findings.tracking(session.id, app, w.h.signal)).toEqual({
      sessionId: session.id,
      available: true,
      on: true,
      estimateBytes: 12_000_000,
      step: null,
    });

    const big = world({ estimate: 200_000_000 });
    const large = await big.start();
    expect(await big.findings.tracking(large.session.id, app, big.h.signal)).toMatchObject({
      available: true,
      on: false,
      estimateBytes: 200_000_000,
    });
    expect(await big.findings.track(large.session.id, true, app, big.h.signal)).toMatchObject({ on: true });
    expect(big.changes).toContainEqual({ sessionId: large.session.id, findingId: null, reason: 'tracking' });

    const none = world({ database: false });
    const plain = await none.start();
    expect(await none.findings.tracking(plain.session.id, app, none.h.signal)).toMatchObject({
      available: false,
      on: false,
      estimateBytes: null,
    });
    await expect(none.findings.track(plain.session.id, true, app, none.h.signal)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notTrackable' },
    });
    expect(none.snapshots.estimate).not.toHaveBeenCalled();
  });

  it('snapshots a step once, as a job with progress, and discards the snapshot of a step left without a finding', async () => {
    const w = world();
    const { session, stepId, other } = await w.start();
    let release!: () => void;
    w.snapshots.hold = new Promise((resolve) => (release = resolve));
    const started = await w.findings.stepStarted(session.id, stepId, app, w.h.signal);
    expect(started.step).toMatchObject({ stepId, state: 'snapshotting' });
    await tick();
    const running = await w.findings.tracking(session.id, app, w.h.signal);
    expect(running.step).toMatchObject({ stepId, state: 'snapshotting', progress: 0.5 });
    expect(running.step!.jobId).toEqual(expect.any(String));
    expect(w.jobs.list().map((job) => job.kind)).toEqual(['snapshot']);
    // Focused again: the same snapshot.
    await w.findings.stepStarted(session.id, stepId, app, w.h.signal);
    release();
    w.snapshots.hold = null;
    await w.settled(session.id);
    expect((await w.findings.tracking(session.id, app, w.h.signal)).step).toEqual({
      stepId,
      state: 'ready',
      progress: 1,
      jobId: null,
    });
    expect(w.snapshots.taken).toHaveLength(1);

    // The next step: the first one's snapshot no diff will use goes.
    await w.findings.stepStarted(session.id, other, app, w.h.signal);
    await w.settled(session.id);
    expect(w.snapshots.discard).toHaveBeenCalledWith(w.snapshots.taken[0]);
    expect(w.snapshots.taken).toHaveLength(2);
  });

  it('cancels the job of a step left while its snapshot runs, and takes none while tracking is off', async () => {
    const w = world();
    const { session, stepId, other } = await w.start();
    w.snapshots.hold = new Promise(() => undefined);
    await w.findings.stepStarted(session.id, stepId, app, w.h.signal);
    await tick();
    const [job] = w.jobs.list();
    w.snapshots.hold = null;
    await w.findings.stepStarted(session.id, other, app, w.h.signal);
    await w.settled(session.id);
    await vi.waitFor(() =>
      expect(w.jobs.list().find((j) => j.jobId === job!.jobId)?.status).toBe('cancelled'),
    );
    expect((await w.findings.tracking(session.id, app, w.h.signal)).step).toMatchObject({
      stepId: other,
      state: 'ready',
    });

    await w.findings.track(session.id, false, app, w.h.signal);
    expect(w.snapshots.discard).toHaveBeenCalledWith(w.snapshots.taken.at(-1));
    expect(await w.findings.stepStarted(session.id, stepId, app, w.h.signal)).toMatchObject({
      on: false,
      step: null,
    });
    expect(w.snapshots.taken).toHaveLength(1);
  });

  it('keeps the step’s snapshot when the finding’s request is cancelled before its diff (security review of #393)', async () => {
    const w = world();
    const { session, stepId } = await w.start();
    await w.findings.stepStarted(session.id, stepId, app, w.h.signal);
    await w.settled(session.id);
    const cancelled = new AbortController();
    cancelled.abort();
    await expect(
      w.findings.create({ sessionId: session.id, stepId, title: 'x' }, app, cancelled.signal),
    ).rejects.toThrow();
    expect(w.snapshots.taken).toHaveLength(1);
    const finding = await w.findings.create({ sessionId: session.id, stepId, title: 'x' }, app, w.h.signal);
    expect(finding.diffState).toBe('ready');
  });

  it('discards a snapshot that arrives after its job was cancelled (security review of #393)', async () => {
    const w = world();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const discard = vi.fn<(snapshotId: string) => Promise<void>>(() => Promise.resolve());
    const job = snapshotJob(
      {
        jobs: w.jobs,
        snapshots: {
          // A snapshot that doesn't stop when asked.
          rows: async () => {
            await held;
            return { snapshotId: 'late' };
          },
          discard,
        },
      },
      { connectionId: 'conn-1', database: 'shop_feature' },
      app,
      () => undefined,
    );
    await tick();
    job.cancel();
    await expect(job.snapshot).rejects.toMatchObject({ code: 'CANCELLED' });
    release();
    await vi.waitFor(() => expect(discard).toHaveBeenCalledWith('late'));
  });

  it('files the step diff from a snapshot at the step and another at the finding, and says when it couldn’t', async () => {
    const w = world();
    const { session, stepId, other } = await w.start();
    await w.findings.stepStarted(session.id, stepId, app, w.h.signal);
    await w.settled(session.id);
    const finding = await w.findings.create({ sessionId: session.id, stepId, title: 'x' }, app, w.h.signal);
    expect(w.snapshots.diff).toHaveBeenCalledWith(
      w.snapshots.taken[0],
      w.snapshots.taken[1],
      expect.anything(),
    );
    expect(finding.diffState).toBe('ready');
    expect(finding.diff?.tables[0]?.inserted).toEqual([{ id: 7, email: SECRET_ROW }]);
    expect(w.h.store.reviewFindings.diff(finding.diff!.id)).toEqual(finding.diff);
    // The step's snapshot was used: a second finding of it has no diff.
    const again = await w.findings.create({ sessionId: session.id, stepId, title: 'y' }, app, w.h.signal);
    expect(again).toMatchObject({ diff: null, diffState: 'notTracked' });

    await w.findings.stepStarted(session.id, other, app, w.h.signal);
    await w.settled(session.id);
    w.snapshots.diff.mockRejectedValueOnce(new Error('disk full'));
    const failed = await w.findings.create(
      { sessionId: session.id, stepId: other, title: 'z' },
      app,
      w.h.signal,
    );
    expect(failed).toMatchObject({ diff: null, diffState: 'failed' });
    expect(w.snapshots.discard).toHaveBeenCalledWith(w.snapshots.taken.at(-1));
  });
});

describe('posting a finding (WP 14.14a)', () => {
  const TITLE =
    'Refund @ana for #12, acme/shop#3, GH-4, !5 and &6 at 3f2a1c0d \\o/ ![x](https://evil.example/x.png)';
  // An issue's title breaks only mentions, references and commit SHAs, and keeps its backslashes, which GitHub shows
  // as they are (security review of #393).
  const POSTED_TITLE =
    `Refund @${ZWNJ}ana for #${ZWNJ}12, acme/shop#${ZWNJ}3, GH${ZWNJ}-4, !${ZWNJ}5 and &${ZWNJ}6 at ` +
    `3f2a1c${ZWNJ}0d \\o/ ![x](https://evil.example/x.png)`;

  async function filed(w = world()) {
    const { session, stepId } = await w.start();
    await w.findings.stepStarted(session.id, stepId, app, w.h.signal);
    await w.settled(session.id);
    w.capture.answer = { requests: [w.request(1)], truncated: false, invalid: 0 };
    w.h.store.reviewEvidence.insert(screenshot(session, stepId));
    const finding = await w.findings.create(
      {
        sessionId: session.id,
        stepId,
        title: TITLE,
        description: 'Steps:\n/close\nsee #12 and https://evil.example\n\\[x\\](//evil.example)',
      },
      app,
      w.h.signal,
    );
    return { w, session, finding };
  }

  it('previews counts and the tester’s words made inert: never a URL, a path, SQL, a log line, a body or a row', async () => {
    const { w, finding } = await filed();
    const preview = await w.findings.preview(finding.id, 'comment', w.h.signal);
    expect(preview).toMatchObject({ as: 'comment', title: null, warnings: [] });
    for (const leaked of [
      SECRET_PATH,
      SECRET_LOG,
      SECRET_BODY,
      SECRET_ROW,
      SECRET_URL,
      'shop.localhost',
      '\n/close',
    ])
      expect(preview.body, leaked).not.toContain(leaked);
    expect(preview.body).toContain('@‌ana');
    // Hunt 6, design call 13: each line of the description is written as a step's note is.
    expect(preview.body).toContain(`> ${testerLine('see #12 and https://evil.example')}`);
    expect(preview.body).toContain('\\!\\[x\\]');
    expect(preview.body).toContain('\\/close');
    // A backslash can't undo quiet's escapes (security review of #393).
    expect(preview.body).toContain('> \\\\\\[x\\\\\\](//evil.example)');
    expect(preview.body).toContain('1 request');
    expect(preview.body).toContain('1 table');
    expect(preview.previewHash).toMatch(/^[0-9a-f]{64}$/);
    const issue = await w.findings.preview(finding.id, 'issue', w.h.signal);
    expect(issue.title).toBe(POSTED_TITLE);
    expect(findingIssueTitle('@'.repeat(FINDING_TITLE_MAX))).toHaveLength(FINDING_ISSUE_TITLE_MAX);
  });

  it('posts exactly what was previewed, as a comment or an issue, and records it', async () => {
    const { w, session, finding } = await filed();
    await expect(w.findings.post(finding.id, 'f'.repeat(64), w.h.signal)).rejects.toMatchObject({
      code: 'PREVIEW_REQUIRED',
      data: { reason: 'missing' },
    });
    const comment = await w.findings.preview(finding.id, 'comment', w.h.signal);
    const posted = await w.findings.post(finding.id, comment.previewHash, w.h.signal);
    expect(posted).toEqual({
      as: 'comment',
      url: expect.stringMatching(/^https:\/\/github\.com\//) as string,
    });
    expect(w.h.github.posts.at(-1)).toMatchObject({
      kind: 'comment',
      number: 128,
      data: { id: null, body: comment.body },
    });
    // A hash posts once.
    await expect(w.findings.post(finding.id, comment.previewHash, w.h.signal)).rejects.toMatchObject({
      code: 'PREVIEW_REQUIRED',
    });

    const issue = await w.findings.preview(finding.id, 'issue', w.h.signal);
    expect(issue.warnings).toEqual(['alreadyPosted']);
    await w.findings.post(finding.id, issue.previewHash, w.h.signal);
    expect(w.h.github.posts.at(-1)).toMatchObject({
      kind: 'issue',
      data: { title: POSTED_TITLE, body: issue.body },
    });
    expect(w.findings.get(finding.id).posted.map((p) => p.as)).toEqual(['comment', 'issue']);
    expect(w.changes).toContainEqual({ sessionId: session.id, findingId: finding.id, reason: 'posted' });
  });

  it('refuses a preview that expired or no longer matches, and puts it back only when nothing was sent', async () => {
    const { w, finding } = await filed();
    const old = await w.findings.preview(finding.id, 'comment', w.h.signal);
    w.h.clock.now = new Date(w.h.clock.now.getTime() + PREVIEW_TTL_MS + 1);
    await expect(w.findings.post(finding.id, old.previewHash, w.h.signal)).rejects.toMatchObject({
      code: 'PREVIEW_REQUIRED',
      data: { reason: 'expired' },
    });
    const preview = await w.findings.preview(finding.id, 'comment', w.h.signal);
    // The screenshot went since: the text changed.
    w.h.store.reviewEvidence.remove(finding.evidenceId!);
    await expect(w.findings.post(finding.id, preview.previewHash, w.h.signal)).rejects.toMatchObject({
      code: 'PREVIEW_REQUIRED',
      data: { reason: 'mismatch' },
    });

    // A failure before the post is sent puts the preview back.
    const issue = await w.findings.preview(finding.id, 'issue', w.h.signal);
    w.h.github.failNext('issueAccess', new Error('offline'));
    await expect(w.findings.post(finding.id, issue.previewHash, w.h.signal)).rejects.toThrow('offline');
    // A failure of the post itself doesn't: the issue may have been filed, so the same press can't file it again
    // (security review of #393).
    w.h.github.failNext('createIssue', new Error('timed out'));
    await expect(w.findings.post(finding.id, issue.previewHash, w.h.signal)).rejects.toThrow('timed out');
    await expect(w.findings.post(finding.id, issue.previewHash, w.h.signal)).rejects.toMatchObject({
      code: 'PREVIEW_REQUIRED',
      data: { reason: 'missing' },
    });
    expect(w.findings.get(finding.id).posted).toEqual([]);
  });

  it('warns of the Issues permission, issues turned off and a moved head, and refuses an issue it may not file', async () => {
    const { w, finding } = await filed();
    w.h.github.issues = { enabled: false, permitted: false };
    w.h.store.reviewSessions.update(finding.sessionId, {
      headSha: sha('b'),
      updatedAt: w.h.clock.now.toISOString(),
    });
    const issue = await w.findings.preview(finding.id, 'issue', w.h.signal);
    expect(issue.warnings).toEqual(['issuesPermission', 'issuesDisabled', 'headMoved']);
    await expect(w.findings.post(finding.id, issue.previewHash, w.h.signal)).rejects.toMatchObject({
      code: 'REMOTE_FORBIDDEN',
      data: { reason: 'permission' },
    });
    expect(w.h.github.posts.some((p) => p.kind === 'issue')).toBe(false);
    // A comment needs neither.
    const comment = await w.findings.preview(finding.id, 'comment', w.h.signal);
    expect(comment.warnings).toEqual(['headMoved']);
    await w.findings.post(finding.id, comment.previewHash, w.h.signal);
  });
});

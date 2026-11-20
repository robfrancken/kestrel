import type { CapturedRequest, FindingTracking, RowsDiffTable } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { countsLine, diffTableText, requestText, trackingLine } from '../composables/findings';
import { useFindingsStore } from '../stores/findings';
import { useSessionStore } from '../stores/session';
import {
  byTestId,
  click,
  mountReview,
  openPull,
  settle,
  startSession,
  type,
  until,
  waitFor,
  type TestApp,
} from './helpers';

// WP 14.14b (capture and snapshot design §8.3, §14; REVIEW-26): findings in the session panel, on the mock. File a
// finding from a step; its records show as text, and Open in sites runs only while capture still holds the request,
// else the finding's copy shows; its step diff opens in database. Posting shows the exact body and the warnings first,
// and Post sends that preview's hash on a press; a preview that changed is shown again. Track database changes shows the
// step snapshot's progress, and Cancel stops its job. review.openFinding opens the finding view and nothing else.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

const FEATURE_X = '0191f0a0-0000-7000-8000-00000000e004';
const t = (key: string, params?: Record<string, unknown>) => `${key}${params ? JSON.stringify(params) : ''}`;

/** The params of each request this window sends for a core method. */
function watchParams(target: TestApp, method: string): unknown[] {
  const sent: unknown[] = [];
  const transport = target.transport();
  const send = transport.send.bind(transport);
  transport.send = (message) => {
    if (message.t === 'req' && message.method === method) sent.push(message.params);
    send(message);
  };
  return sent;
}

/** Commands run elsewhere, recorded instead of run: the other applets' hand-offs. */
function recordCommands(target: TestApp, ids: string[]): { id: string; args: unknown }[] {
  const ran: { id: string; args: unknown }[] = [];
  const commands = target.shell.featureContext.commands;
  const execute = commands.execute.bind(commands);
  vi.spyOn(commands, 'execute').mockImplementation((commandId, args) => {
    if (!ids.includes(commandId)) return execute(commandId, args);
    ran.push({ id: commandId, args });
    return Promise.resolve();
  });
  return ran;
}

const firstStep = (): string => useSessionStore().session!.steps[0]!.id;

/** #128 on feature-x's branch site, so database changes are tracked and the site's records kept. */
async function onBranchSite(): Promise<void> {
  app = await mountReview({ scenario: 'sites' });
  await startSession(128);
  await useSessionStore().setTarget({ kind: 'site', branch: 'feature-x', siteId: null });
  await until(() => {
    const target = useSessionStore().session?.target;
    return target?.kind === 'site' && target.siteId === FEATURE_X;
  });
}

/** The review window's capture of a step, as its Capture button takes one. */
async function capture(stepId: string): Promise<void> {
  const core = app!.shell.core.client;
  const sessionId = useSessionStore().session!.id;
  const browser = await core.review.browser.open({ sessionId });
  await core.review.browser.capture({ browserId: browser.id, stepId });
  await settle(50);
}

async function file(stepId: string, title: string): Promise<void> {
  await click(`review.step.${stepId}.finding`);
  type(await waitFor('review.finding.file.titleInput'), title);
  await settle();
  await click('review.finding.file.submit');
  await waitFor('review.finding.view');
}

describe('in words and text', () => {
  it('counts what a finding holds, leaving out what it has none of', () => {
    const counts = { requests: 2, queries: 3, exceptions: 1, logs: 0, mail: 0, jobs: 0, tables: 2, rows: 3 };
    expect(countsLine(counts, t)).toBe(
      'review.finding.count.requests{"n":2} · review.finding.count.queries{"n":3} · review.finding.count.exceptions{"n":1} · review.finding.count.tables{"n":2,"rows":3}',
    );
  });

  it('says where the step snapshot is', () => {
    const base: FindingTracking = { sessionId: 's', available: true, on: true, estimateBytes: 1, step: null };
    const size = () => '1 B';
    expect(trackingLine({ ...base, available: false }, t, size)).toBe('review.finding.tracking.unavailable');
    expect(trackingLine(base, t, size)).toBe('review.finding.tracking.estimate{"size":"1 B"}');
    expect(
      trackingLine(
        { ...base, step: { stepId: 'a', state: 'snapshotting', progress: 0.42, jobId: 'job-1' } },
        t,
        size,
      ),
    ).toBe('review.finding.tracking.progress{"percent":42}');
    expect(
      trackingLine({ ...base, step: { stepId: 'a', state: 'failed', progress: null, jobId: null } }, t, size),
    ).toBe('review.finding.tracking.failed');
  });

  it('writes a diff and a record as text: markup in them stays text', () => {
    const table: RowsDiffTable = {
      name: 'orders',
      inserted: [{ id: 1, note: '<b>new</b>' }],
      updated: [{ key: { id: 2 }, changes: { status: { from: 'paid', to: 'refunded' } } }],
      deleted: [{ id: 3 }],
      omitted: 0,
      keyless: false,
    };
    expect(diffTableText(table, t)).toBe(
      '+ id=1, note="<b>new</b>"\n~ id=2: status "paid" → "refunded"\n− id=3',
    );
    const request = {
      route: null,
      queries: [{ sql: 'select 1', bindings: [7], timeMs: 1.5, connection: 'mysql', origin: null }],
      exceptions: [{ class: 'Error', message: '<script>x</script>', file: 'a.php', line: 3, trace: [] }],
      logs: [{ level: 'error', message: 'Boom', context: null, channel: null, at: '' }],
      mail: [],
      jobs: [],
    } as unknown as CapturedRequest;
    const queued = {
      ...request,
      queries: [],
      exceptions: [],
      logs: [],
      jobs: [
        { job: 'App\\Jobs\\Refund', queue: null, connection: null, delay: null, payloadBytes: null, at: '' },
      ],
    } as unknown as CapturedRequest;
    // #396, 5: the queue a job names, else the locale's word for the default one.
    expect(requestText(queued, t)).toBe(
      'review.finding.request.job{"job":"App\\\\Jobs\\\\Refund","queue":"review.finding.request.defaultQueue"}',
    );
    expect(requestText(request, t)).toBe(
      'review.finding.request.query{"ms":1.5} select 1 [7]\nreview.finding.request.exception Error: <script>x</script> (a.php:3)\nerror: Boom',
    );
  });
});

describe('a finding filed from a step', () => {
  it('keeps the site’s records as text, and opens one in sites only while capture still holds it', async () => {
    await onBranchSite();
    const ran = recordCommands(app!, ['sites.openRequest', 'database.openSnapshotDiff']);
    const step = firstStep();
    await capture(step);
    await file(step, 'Refunding two orders fails with a 500');

    const records = await waitFor('review.finding.records');
    expect(records.textContent).toContain('POST /refunds 500');
    expect(records.textContent).toContain('update `users`');
    expect(records.querySelector('a, script, img, iframe')).toBeNull();
    const [first, second] = useFindingsStore().viewing!.requests;
    await click(`review.finding.request.${first!.requestId}.open`);
    expect(ran).toEqual([{ id: 'sites.openRequest', args: { payload: { requestId: first!.requestId } } }]);

    await app!.shell.core.client.capture.requests.clear({ siteId: FEATURE_X });
    await click(`review.finding.request.${second!.requestId}.open`);
    await waitFor(`review.finding.request.${second!.requestId}.copy`);
    expect(ran).toHaveLength(1);
    expect(byTestId(`review.finding.request.${second!.requestId}.open`)).toBeNull();
  });

  it('shows the step’s database changes once its snapshot was taken, and opens them in database', async () => {
    await onBranchSite();
    const ran = recordCommands(app!, ['database.openSnapshotDiff']);
    const step = firstStep();
    byTestId(`review.step.${step}`)?.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    await until(() => useFindingsStore().tracking?.step?.state === 'ready', 15_000);
    await file(step, 'The refund row stays pending');

    await waitFor('review.finding.diff.table.orders');
    await click('review.finding.diff.open');
    expect(ran).toEqual([
      {
        id: 'database.openSnapshotDiff',
        args: { payload: { diffId: useFindingsStore().viewing!.diff!.id } },
      },
    ]);
  });
});

// Hunt 6, design calls 7, 11, 12 and 22: on a session testing at a URL.
describe('a finding on a URL session', () => {
  async function atUrl(): Promise<string> {
    app = await mountReview();
    await startSession(128);
    await useSessionStore().setTarget({ kind: 'url', url: 'https://staging.acme.com/' });
    await until(() => useSessionStore().session?.target.kind === 'url');
    return firstStep();
  }

  it('prefills the title from the step’s note, and lists only what it keeps: no site records or database', async () => {
    const step = await atUrl();
    await useSessionStore().setNote(step, '\n  The second order stays paid  \nThen the total is wrong');
    await click(`review.step.${step}.finding`);
    expect(((await waitFor('review.finding.file.titleInput')) as HTMLInputElement).value).toBe(
      'The second order stays paid',
    );
    const kept = byTestId('review.finding.file.bundled')?.textContent ?? '';
    expect(kept).not.toContain('site’s records');
    expect(byTestId('review.finding.file.bundled.database')).toBeNull();
  });

  it('shows the Capture tile as nothing to play when the finding kept no capture', async () => {
    const step = await atUrl();
    await file(step, 'Refunding fails');
    const tile = await waitFor('review.finding.view.capture');
    expect(tile.className).not.toContain('bg-primary');
    expect(tile.querySelector('.lucide-play')).toBeNull();
  });

  it('says why database changes aren’t tracked only for a target they could be tracked on', async () => {
    await atUrl();
    const findings = useFindingsStore();
    const sessions = useSessionStore();
    const sessionId = sessions.session!.id;
    findings.tracking = { sessionId, available: false, on: false, estimateBytes: null, step: null };
    await settle();
    expect(byTestId('review.findings.tracking')).toBeNull();
    sessions.session = { ...sessions.session!, target: { kind: 'site', branch: 'feature-x', siteId: null } };
    await settle();
    expect(byTestId('review.findings.tracking')?.textContent).toContain('tracked only for a branch site');
  });
});

describe('posting a finding', () => {
  it('shows the exact body and the warnings, and posts that preview’s hash only on Post', async () => {
    app = await mountReview();
    const posted = watchParams(app, 'review.findings.post');
    // #131's seeded session: its head moved past the commit the session tests.
    await openPull(131);
    await waitFor('review.checklist');
    await file(firstStep(), 'The totals don’t add up');

    await click('review.finding.preview.comment');
    const body = await waitFor('review.finding.preview.body');
    expect(body.textContent).toContain('The totals don’t add up');
    expect(byTestId('review.finding.preview.warning.headMoved')).not.toBeNull();
    expect(posted).toEqual([]);

    await click('review.finding.preview.issue');
    await until(() => byTestId('review.finding.preview.title') !== null);
    expect(byTestId('review.finding.preview.title')?.textContent).toContain('The totals don’t add up');
    expect(byTestId('review.finding.preview.warning.issuesPermission')).not.toBeNull();
    // UI clarity audit item 55: Post names the repository and says who sees the issue.
    expect(byTestId('review.finding.postConfirm')?.textContent?.trim()).toBe('Create issue in acme/shop');
    expect(byTestId('review.finding.post.issueHint')?.textContent).toContain(
      'everyone who can see the repository',
    );

    await click('review.finding.postConfirm');
    await waitFor('review.finding.posted');
    expect(posted).toEqual([
      {
        findingId: useFindingsStore().viewing!.id,
        previewHash: expect.stringMatching(/^[0-9a-f]{64}$/) as string,
      },
    ]);
    const open = vi.spyOn(app.shell.platform, 'openExternal').mockResolvedValue();
    await click('review.finding.posted.0.open');
    expect(open).toHaveBeenCalledWith(
      expect.stringMatching(/^https:\/\/github\.com\/acme\/shop\/issues\/\d+$/),
    );
  });

  it('shows the preview again, instead of posting, when the one on screen no longer matches', async () => {
    app = await mountReview();
    await startSession(128);
    await file(firstStep(), 'The totals don’t add up');
    await click('review.finding.preview.comment');
    await waitFor('review.finding.preview.body');
    // Another window previewed it as an issue since: the comment's hash is no longer the finding's preview.
    await app.shell.core.client.review.findings.preview({
      findingId: useFindingsStore().viewing!.id,
      as: 'issue',
    });

    await click('review.finding.postConfirm');
    await waitFor('review.finding.preview.changed');
    expect(useFindingsStore().viewing!.posted).toEqual([]);
  });
  it('says a post that failed once its request went out may have been posted, and never retries it', async () => {
    app = await mountReview();
    const posted = watchParams(app, 'review.findings.post');
    await startSession(128);
    await file(firstStep(), 'fail-post: the totals');
    await click('review.finding.preview.comment');
    await waitFor('review.finding.preview.body');

    await click('review.finding.postConfirm');
    await waitFor('review.finding.post.unsure');
    expect(byTestId('review.finding.preview')).toBeNull();
    expect(posted).toHaveLength(1);
    // It stays, beside Post, through a new preview and a reopen: one more press could file a duplicate (#396, 1).
    await click('review.finding.preview.comment');
    await waitFor('review.finding.preview.body');
    expect(byTestId('review.finding.post.unsure')).not.toBeNull();
    const findingId = useFindingsStore().viewing!.id;
    await click('review.finding.close');
    await click(`review.findings.${findingId}.open`);
    await waitFor('review.finding.post.unsure');
    expect(posted).toHaveLength(1);
  });

  it('offers no Post in a finding of another session, and closes the view when the session changes (#396, 2)', async () => {
    app = await mountReview();
    await startSession(128);
    await file(firstStep(), 'The totals don’t add up');
    const findingId = useFindingsStore().viewing!.id;
    await click('review.finding.preview.comment');
    await waitFor('review.finding.preview.body');

    await openPull(131);
    await until(() => byTestId('review.finding.view') === null);
    await app.shell.commands.execute('review.openFinding', { payload: { findingId } });
    await waitFor('review.finding.view.title');
    expect(byTestId('review.finding.preview.comment')).toBeNull();
    expect(byTestId('review.finding.postConfirm')).toBeNull();
  });

  it('never shows a preview under a view that closed before it came (#396, 3)', async () => {
    app = await mountReview();
    await startSession(128);
    await file(firstStep(), 'The totals don’t add up');
    const store = useFindingsStore();
    const asked = store.previewAs('comment');
    store.close();
    await asked;
    expect(store.preview).toBeNull();
  });
});

describe('Track database changes', () => {
  it('shows the step snapshot’s progress while its job runs, and Cancel stops it', async () => {
    await onBranchSite();
    const cancelled = watchParams(app!, 'jobs.cancel');
    expect((await waitFor('review.findings.track')).getAttribute('data-state')).toBe('checked');
    const step = firstStep();
    byTestId(`review.step.${step}`)?.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    await waitFor('review.findings.cancelSnapshot');
    const jobId = useFindingsStore().tracking?.step?.jobId;

    await click('review.findings.cancelSnapshot');
    expect(cancelled).toEqual([{ jobId }]);
    await until(() => useFindingsStore().tracking?.step?.state === 'failed');
    expect(byTestId('review.findings.cancelSnapshot')).toBeNull();
  });

  it('takes a step’s snapshot only the first time the step is focused', async () => {
    await onBranchSite();
    const started = watchParams(app!, 'review.findings.stepStarted');
    const row = byTestId(`review.step.${firstStep()}`)!;
    row.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    await settle(50);
    row.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    await settle(50);
    expect(started).toHaveLength(1);
  });
});

describe('review.openFinding', () => {
  it('opens the finding view, and nothing of it elsewhere', async () => {
    app = await mountReview();
    await startSession(128);
    const made = await app.shell.core.client.review.findings.create({
      sessionId: useSessionStore().session!.id,
      stepId: firstStep(),
      title: 'Opened from elsewhere',
    });
    const ran = recordCommands(app, ['sites.openRequest', 'database.openSnapshotDiff']);
    await app.shell.commands.execute('review.openFinding', { payload: { findingId: made.id } });
    expect((await waitFor('review.finding.view.title')).textContent).toBe('Opened from elsewhere');
    expect(ran).toEqual([]);
  });
});

import { describe, expect, it } from 'vitest';

import { harness, PROJECT_FILE, sessionEvents, sha, shop } from './fakes';

// Review Phase 2 plan §3.1 and §3.6: the pull request's checkboxes as steps, what changed since the tested commit,
// and Update, which starts a new session at the head carrying what still holds.

type H = ReturnType<typeof harness>;

/** The base branch's project file with `refunds` scoped to app/Refunds/**. */
const SCOPED = JSON.stringify({
  ...(JSON.parse(PROJECT_FILE) as object),
  review: {
    checklists: [
      {
        id: 'smoke',
        name: 'Smoke test',
        default: true,
        steps: [
          'Sign in as the seeded admin',
          { id: 'refunds', title: 'Refund two orders at once', paths: ['app/Refunds/**'] },
        ],
      },
    ],
  },
});

function scoped(): H {
  const h = harness();
  h.github.files.set('main', SCOPED);
  return h;
}

const start = (h: H, extra: Record<string, unknown> = {}) =>
  h.service.sessions.start(
    { repository: shop, number: 128, checklist: { kind: 'file', id: 'smoke' }, ...extra },
    h.signal,
  );

const pull128 = (h: H) => h.github.pullRequests.find((p) => p.number === 128)!;

/** Someone pushed `head` to #128, and GitHub compares it with the tested commit as `files`. */
function push(h: H, head: string, files: string[], status: 'ahead' | 'diverged' = 'ahead') {
  pull128(h).headSha = head;
  h.github.comparisons.set(`${sha('a')}...${head}`, { status, aheadBy: 2, files, truncated: false });
}

async function passAll(h: H, sessionId: string, note = '') {
  const session = await h.service.sessions.get(sessionId, h.signal);
  for (const step of session.steps)
    h.service.sessions.setStep({ sessionId, stepId: step.id, result: 'pass', note });
}

describe("the pull request's checkboxes (plan §3.6)", () => {
  it('become steps after the checklist, marked fromPullRequest, unless pullSteps is false', async () => {
    const h = harness();
    pull128(h).body =
      'Adds refunds.\n\n- [ ] Refunds two orders\n- [x] Sends one email\n```\n- [ ] in code\n```';
    const session = await start(h);
    expect(session.steps.map((s) => [s.id, s.fromPullRequest, s.addedByTester])).toEqual([
      ['sign-in-as-the-seeded-admin', false, false],
      ['refunds', false, false],
      ['pr-refunds-two-orders', true, false],
      ['pr-sends-one-email', true, false],
    ]);
    const plain = await start(h, { restart: true, pullSteps: false });
    expect(plain.steps.some((s) => s.fromPullRequest)).toBe(false);
  });

  it("puts the tester's own steps after them, and keeps every step's id unique", async () => {
    const h = harness();
    pull128(h).body = '- [ ] Refund two orders at once';
    const session = await start(h);
    const updated = h.service.sessions.update(session.id, { extraSteps: ['Refund two orders at once'] });
    expect(updated.steps.map((s) => s.id)).toEqual([
      'sign-in-as-the-seeded-admin',
      'refunds',
      'pr-refund-two-orders-at-once',
      'added-refund-two-orders-at-once',
    ]);
  });
});

describe('review.sessions.compare (plan §3.1)', () => {
  it('names the files changed since the tested commit and the steps Update would re-test', async () => {
    const h = scoped();
    const session = await start(h);
    await passAll(h, session.id);
    push(h, sha('b'), ['app/Refunds/Totals.php', 'README.md']);
    expect(await h.service.sessions.compare(session.id, h.signal)).toEqual({
      testedSha: sha('a'),
      headSha: sha('b'),
      status: 'ahead',
      aheadBy: 2,
      files: ['app/Refunds/Totals.php', 'README.md'],
      truncated: false,
      baseChanged: false,
      retest: ['refunds'],
    });
  });

  it('asks GitHub once per pair of commits, and not at all when the head is the tested commit', async () => {
    const h = scoped();
    const session = await start(h);
    expect(await h.service.sessions.compare(session.id, h.signal)).toMatchObject({
      status: 'identical',
      aheadBy: 0,
      files: [],
      retest: [],
    });
    expect(h.github.calls.filter((c) => c === 'compare')).toHaveLength(0);
    push(h, sha('b'), ['README.md']);
    await h.service.sessions.compare(session.id, h.signal);
    await h.service.sessions.compare(session.id, h.signal);
    expect(h.github.calls.filter((c) => c === 'compare')).toHaveLength(1);
  });

  it('re-tests every step when GitHub can’t compare (a force-push), and passes other errors on', async () => {
    const h = scoped();
    const session = await start(h);
    await passAll(h, session.id);
    pull128(h).headSha = sha('c'); // no comparison known: unknown
    const comparison = await h.service.sessions.compare(session.id, h.signal);
    expect(comparison).toMatchObject({
      status: 'unknown',
      retest: ['sign-in-as-the-seeded-admin', 'refunds'],
    });
    pull128(h).headSha = sha('d');
    h.github.failNext('compare', Object.assign(new Error('limited'), { code: 'RATE_LIMITED' }));
    await expect(h.service.sessions.compare(session.id, h.signal)).rejects.toMatchObject({
      code: 'RATE_LIMITED',
    });
  });
});

describe('review.sessions.compare counts what Update marks (security review of #301)', () => {
  it('only answered steps, with titles changed at the base and the pull request’s checkboxes read again', async () => {
    const h = scoped();
    pull128(h).body = '- [ ] Totals update';
    const session = await start(h);
    // Answered: the admin step, the refunds step and the checkbox; the tester's own step isn't.
    h.service.sessions.update(session.id, { extraSteps: ['Check the PDF'] });
    for (const stepId of ['sign-in-as-the-seeded-admin', 'refunds', 'pr-totals-update'])
      h.service.sessions.setStep({ sessionId: session.id, stepId, result: 'pass' });
    h.github.files.set('main', SCOPED.replace('Refund two orders at once', 'Refund three orders at once'));
    pull128(h).body = '- [ ] Totals update\n- [ ] Emails go out';
    push(h, sha('b'), ['README.md'], 'diverged');
    const comparison = await h.service.sessions.compare(session.id, h.signal);
    const updated = await h.service.sessions.updateHead(session.id, h.signal);
    const marked = updated.steps.filter((s) => s.retest).map((s) => s.id);
    expect(marked).toEqual(['sign-in-as-the-seeded-admin', 'refunds', 'pr-totals-update']);
    expect(comparison.retest).toEqual(marked);
  });

  it('nothing for a step to re-test that was never answered', async () => {
    const h = scoped();
    const session = await start(h);
    push(h, sha('b'), ['app/Refunds/Totals.php']);
    expect((await h.service.sessions.compare(session.id, h.signal)).retest).toEqual([]);
  });
});

describe('review.sessions.updateHead (plan §3.1)', () => {
  it('carries a result set while GitHub answered, from the session as it is then', async () => {
    const h = scoped();
    const session = await start(h);
    push(h, sha('b'), ['README.md']);
    const compare = h.github.compare.bind(h.github);
    h.github.compare = async (...args) => {
      h.service.sessions.setStep({
        sessionId: session.id,
        stepId: 'refunds',
        result: 'fail',
        note: 'Off by one',
      });
      h.service.sessions.update(session.id, { extraSteps: ['Check the PDF'] });
      h.service.sessions.setStep({ sessionId: session.id, stepId: 'added-check-the-pdf', result: 'pass' });
      return compare(...args);
    };
    const updated = await h.service.sessions.updateHead(session.id, h.signal);
    expect(updated.steps.find((s) => s.id === 'added-check-the-pdf')).toMatchObject({ result: 'pass' });
    expect(updated.steps.find((s) => s.id === 'refunds')).toMatchObject({
      result: 'fail',
      note: 'Off by one',
      retest: false,
      previous: { sha: sha('a'), result: 'fail', note: 'Off by one' },
    });
  });

  it('starts at the head, carries untouched results and marks the rest to re-test', async () => {
    const h = scoped();
    const session = await start(h);
    await passAll(h, session.id, 'Fine');
    push(h, sha('b'), ['app/Refunds/Totals.php']);
    const updated = await h.service.sessions.updateHead(session.id, h.signal);
    expect(updated).toMatchObject({
      testedSha: sha('b'),
      headSha: sha('b'),
      state: 'open',
      updatedFrom: { sessionId: session.id, sha: sha('a'), comparison: 'ahead' },
    });
    expect(updated.steps.map((s) => [s.id, s.result, s.note, s.retest, s.previous])).toEqual([
      ['sign-in-as-the-seeded-admin', 'pass', 'Fine', false, { sha: sha('a'), result: 'pass', note: 'Fine' }],
      ['refunds', null, '', true, { sha: sha('a'), result: 'pass', note: 'Fine' }],
    ]);
    expect((await h.service.sessions.get(session.id, h.signal)).state).toBe('superseded');
    expect(sessionEvents(h).slice(-2)).toEqual([
      { sessionId: session.id, reason: 'superseded' },
      { sessionId: updated.id, reason: 'created' },
    ]);
  });

  it('re-tests every step after a force-push, and a step whose title changed at the base', async () => {
    const h = scoped();
    const session = await start(h);
    await passAll(h, session.id);
    push(h, sha('b'), ['README.md'], 'diverged');
    const forced = await h.service.sessions.updateHead(session.id, h.signal);
    expect(forced.steps.every((s) => s.retest && s.result === null)).toBe(true);

    const h2 = scoped();
    const first = await start(h2);
    await passAll(h2, first.id);
    h2.github.files.set(
      'main',
      SCOPED.replace('Sign in as the seeded admin', 'Sign in as the admin').replace(
        'Refund two orders at once',
        'Refund three orders at once',
      ),
    );
    push(h2, sha('b'), ['README.md']);
    const retitled = await h2.service.sessions.updateHead(first.id, h2.signal);
    // A string step's id is its slug, so a new title is a new step; an object step keeps its id and is re-tested.
    expect(retitled.steps.map((s) => [s.id, s.result, s.retest])).toEqual([
      ['sign-in-as-the-admin', null, false],
      ['refunds', null, true],
    ]);
  });

  it("reads the base's checklist, the pull request's checkboxes and the tester's own steps again", async () => {
    const h = scoped();
    pull128(h).body = '- [ ] Totals update';
    const session = await start(h);
    h.service.sessions.update(session.id, { extraSteps: ['Check the PDF'] });
    await passAll(h, session.id);
    pull128(h).body = '- [ ] Totals update\n- [ ] Emails go out';
    push(h, sha('b'), ['README.md']);
    const updated = await h.service.sessions.updateHead(session.id, h.signal);
    expect(updated.steps.map((s) => [s.id, s.result])).toEqual([
      ['sign-in-as-the-seeded-admin', 'pass'],
      ['refunds', 'pass'],
      ['pr-totals-update', 'pass'],
      ['pr-emails-go-out', null],
      ['added-check-the-pdf', 'pass'],
    ]);
    expect(updated.steps.find((s) => s.id === 'added-check-the-pdf')?.addedByTester).toBe(true);
  });

  it('keeps the target and the browser, and refuses when nothing changed', async () => {
    const h = scoped();
    const session = await start(h);
    h.service.sessions.update(session.id, {
      target: { kind: 'url', url: 'https://staging.acme.com/' },
      environment: { browser: 'Safari' },
    });
    await expect(h.service.sessions.updateHead(session.id, h.signal)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'headUnchanged' },
    });
    push(h, sha('b'), []);
    const updated = await h.service.sessions.updateHead(session.id, h.signal);
    expect(updated).toMatchObject({
      target: { kind: 'url', url: 'https://staging.acme.com/' },
      environment: { os: 'macOS 26', browser: 'Safari' },
    });
    await expect(h.service.sessions.updateHead(session.id, h.signal)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'superseded' },
    });
  });

  it('refuses when the file checklist is gone from the base, and changes nothing', async () => {
    const h = scoped();
    const session = await start(h);
    h.github.files.set('main', JSON.stringify({ version: 1, environments: [], review: { checklists: [] } }));
    push(h, sha('b'), []);
    await expect(h.service.sessions.updateHead(session.id, h.signal)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect((await h.service.sessions.get(session.id, h.signal)).state).toBe('open');
  });

  it('moves the screenshots to the new session, each keeping the commit it was taken on', async () => {
    const h = scoped();
    const session = await start(h);
    h.store.reviewEvidence.insert({
      id: 'e1',
      sessionId: session.id,
      stepId: 'refunds',
      mime: 'image/png',
      bytes: 10,
      width: 1,
      height: 1,
      sha: sha('a'),
      sha256: 'e'.repeat(64),
      createdAt: '2026-10-21T10:00:00.000Z',
    });
    push(h, sha('b'), []);
    const updated = await h.service.sessions.updateHead(session.id, h.signal);
    expect(h.store.reviewEvidence.list(updated.id).map((e) => [e.id, e.sha])).toEqual([['e1', sha('a')]]);
  });

  it('clears a carried or re-test mark once the tester sets that step again', async () => {
    const h = scoped();
    const session = await start(h);
    await passAll(h, session.id);
    push(h, sha('b'), ['app/Refunds/Totals.php']);
    const updated = await h.service.sessions.updateHead(session.id, h.signal);
    h.service.sessions.setStep({
      sessionId: updated.id,
      stepId: 'refunds',
      result: 'fail',
      note: 'Broken now',
    });
    h.service.sessions.setStep({
      sessionId: updated.id,
      stepId: 'sign-in-as-the-seeded-admin',
      result: 'pass',
    });
    const after = await h.service.sessions.get(updated.id, h.signal);
    expect(after.steps.map((s) => [s.id, s.result, s.retest, s.previous])).toEqual([
      ['sign-in-as-the-seeded-admin', 'pass', false, null],
      ['refunds', 'fail', false, null],
    ]);
  });
});

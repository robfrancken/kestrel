import { describe, expect, it } from 'vitest';

import { MAIN_EVENTS, MAIN_METHODS } from '#contracts/main';
import { CORE_EVENTS } from '#contracts/events';
import { CORE_METHODS } from '#contracts/methods';
import {
  APPROVAL_REASONS,
  BROWSER_REFUSALS,
  EXPLORE_REFUSALS,
  TargetUrlSchema,
  WithdrawPreviewSchema,
  WithdrawRecordSchema,
  ApprovalQuerySchema,
  ApprovalStatusSchema,
  CAPTURE_LIMITS,
  CaptureRequestSchema,
  ChecklistChoiceSchema,
  EXPLORE_MINUTES,
  NOTE_KINDS,
  NOTES_PER_SESSION_MAX,
  OVERLAY_BLENDS,
  PREFLIGHT_WARNINGS,
  RANGE_PULLS_MAX,
  REVIEW_METHODS,
  REVIEW_ROLES,
  ReviewCaptureSchema,
  ReviewSessionSchema,
  ReviewStepSchema,
  ReviewSubmissionSchema,
  stepsForMode,
  SUBMIT_WARNINGS,
  SubmitPreviewSchema,
  verdictBlocks,
  type ReviewStep,
} from '../index';

// Review Phase 3 plan §6 (2.33.0): exploratory sessions and notes, role modes, the review window and its captures,
// GitLab's sign-off shapes, and the gate across a range. Phase 2 sessions, steps and submissions parse with the new
// fields' defaults.

const repository = { host: 'github.com', owner: 'acme', name: 'shop' };
const sha = 'a'.repeat(40);
const head = 'b'.repeat(40);
const params = <M extends keyof typeof REVIEW_METHODS>(name: M) => CORE_METHODS[name].params;
const results = <M extends keyof typeof REVIEW_METHODS>(name: M) => CORE_METHODS[name].result;

const phase2Step = {
  id: 'refunds',
  title: 'Refund two orders',
  detail: null,
  paths: [],
  addedByTester: false,
  fromPullRequest: false,
  retest: false,
  previous: null,
  evidence: 0,
  result: null,
  note: '',
};

const phase2Session = {
  id: 's1',
  repository,
  number: 128,
  title: 'Add bulk refunds',
  author: 'ana-dev',
  mine: false,
  baseRef: 'main',
  currentBaseRef: 'main',
  testedSha: sha,
  headSha: sha,
  checklist: { kind: 'file', id: 'smoke', name: 'Smoke test', check: 'QA', source: { ref: 'main', sha } },
  steps: [phase2Step],
  target: { kind: 'none' },
  environment: { os: 'macOS 26', browser: null },
  projectId: null,
  environmentKey: null,
  state: 'open',
  submissions: [],
  updatedFrom: null,
  createdAt: '2026-10-27T10:00:00.000Z',
  updatedAt: '2026-10-27T10:00:00.000Z',
};

const step = (patch: Partial<ReviewStep> = {}): ReviewStep => ({
  ...ReviewStepSchema.parse(phase2Step),
  ...patch,
});

describe('Phase 2 records under Phase 3 (plan §6.2)', () => {
  it("gives a Phase 2 step and session the new fields' defaults", () => {
    expect(ReviewStepSchema.parse(phase2Step)).toMatchObject({ roles: [], captures: 0 });
    expect(ReviewSessionSchema.parse(phase2Session)).toMatchObject({ mode: 'qa', explore: null });
  });

  it('gives a Phase 2 submission no external check', () => {
    const submission = ReviewSubmissionSchema.parse({
      id: 'u1',
      sessionId: 's1',
      verdict: 'approve',
      sha,
      state: 'posted',
      review: null,
      record: null,
      comment: null,
      error: null,
      at: '2026-10-27T10:00:00.000Z',
    });
    expect(submission.external).toBeNull();
  });

  it('gives a Phase 2 preview no external check and no unapprove', () => {
    const preview = SubmitPreviewSchema.parse({
      previewHash: 'c'.repeat(64),
      testedSha: sha,
      headSha: sha,
      review: { event: 'APPROVE', body: 'ok' },
      record: { kind: 'none' },
      comment: { mode: 'create', body: 'ok' },
      warnings: [],
    });
    expect(preview).toMatchObject({ externalCheck: null, unapprove: false });
  });
});

describe('role modes (plan §3.2.3)', () => {
  const steps = [
    step({ id: 'everyone' }),
    step({ id: 'qa-only', roles: ['qa'] }),
    step({ id: 'design-only', roles: ['design'] }),
    step({ id: 'product-and-design', roles: ['product', 'design'] }),
  ];

  it('keeps the steps for a mode, and the steps for everyone', () => {
    expect(REVIEW_ROLES).toEqual(['qa', 'design', 'product']);
    expect(stepsForMode(steps, 'qa').map((s) => s.id)).toEqual(['everyone', 'qa-only']);
    expect(stepsForMode(steps, 'design').map((s) => s.id)).toEqual([
      'everyone',
      'design-only',
      'product-and-design',
    ]);
    expect(stepsForMode(steps, 'product').map((s) => s.id)).toEqual(['everyone', 'product-and-design']);
  });

  it('starts a session in a mode, and refuses an unknown one', () => {
    const start = params('review.sessions.start');
    const base = { repository, number: 128, checklist: { kind: 'builtIn' } };
    expect(start.parse({ ...base, mode: 'product' })).toMatchObject({ mode: 'product' });
    expect(start.safeParse({ ...base, mode: 'manager' }).success).toBe(false);
  });

  it('warns when a session left steps out, so no check is posted', () => {
    expect(SUBMIT_WARNINGS).toContain('partialChecklist');
    expect(SUBMIT_WARNINGS).toContain('approvalWithdrawn');
  });
});

describe('exploratory sessions and notes (plan §3.2.1)', () => {
  it('takes a charter and a time box from a fixed list', () => {
    expect(EXPLORE_MINUTES).toEqual([15, 30, 45, 60, 90, 120]);
    const choice = { kind: 'explore', charter: 'Explore refunds with partial payments', minutes: 60 };
    expect(ChecklistChoiceSchema.parse(choice)).toEqual(choice);
    for (const bad of [
      { ...choice, minutes: 20 },
      { ...choice, charter: '' },
      { ...choice, charter: 'x'.repeat(2_001) },
    ])
      expect(ChecklistChoiceSchema.safeParse(bad).success, JSON.stringify(bad).slice(0, 60)).toBe(false);
  });

  it('keeps the timer in the session', () => {
    const explore = { charter: 'Refunds', minutes: 45, runningSince: null, elapsedMs: 120_000 };
    const session = ReviewSessionSchema.parse({
      ...phase2Session,
      checklist: { kind: 'explore', id: null, name: 'Exploratory session', check: 'QA', source: null },
      steps: [{ ...phase2Step, id: 'charter', title: 'Refunds' }],
      explore,
    });
    expect(session.explore).toEqual(explore);
    expect(
      results('review.explore.timer').safeParse({ ...explore, runningSince: '2026-10-27T10:00:00.000Z' })
        .success,
    ).toBe(true);
    expect(params('review.explore.timer').safeParse({ sessionId: 's1', action: 'stop' }).success).toBe(false);
  });

  it('takes notes of four kinds, bounded', () => {
    expect(NOTE_KINDS).toEqual(['bug', 'question', 'idea', 'note']);
    expect(NOTES_PER_SESSION_MAX).toBe(200);
    const add = params('review.notes.add');
    expect(add.parse({ sessionId: 's1', kind: 'bug', text: 'Totals off by a cent' })).toMatchObject({
      kind: 'bug',
    });
    for (const bad of [
      { sessionId: 's1', kind: 'rant', text: 'x' },
      { sessionId: 's1', kind: 'bug', text: '' },
      { sessionId: 's1', kind: 'bug', text: 'x'.repeat(4_001) },
    ])
      expect(add.safeParse(bad).success).toBe(false);
    expect(
      results('review.notes.list').safeParse(
        Array.from({ length: NOTES_PER_SESSION_MAX + 1 }, (_, n) => ({
          id: `n${n}`,
          sessionId: 's1',
          kind: 'note',
          text: 'x',
          evidenceId: null,
          at: '2026-10-27T10:00:00.000Z',
          elapsedMs: 0,
        })),
      ).success,
    ).toBe(false);
  });

  it('previews a wrap-up and posts exactly that, by its hash', () => {
    expect(
      params('review.explore.preview').safeParse({ sessionId: 's1', summary: 'x'.repeat(4_001) }).success,
    ).toBe(false);
    expect(
      results('review.explore.preview').parse({
        previewHash: 'c'.repeat(64),
        comment: { mode: 'create', body: 'Exploratory session' },
      }),
    ).toBeTruthy();
    expect(params('review.explore.post').safeParse({ sessionId: 's1', previewHash: 'short' }).success).toBe(
      false,
    );
  });
});

describe('the review window (plan §3.1, §6.4)', () => {
  const browser = {
    id: 'b1',
    sessionId: 's1',
    url: 'http://pr-128.shop.localhost:8180/orders?page=…',
    loopback: ['pr-128.shop.localhost:8180'],
    hosts: [{ host: 'fonts.bunny.net', port: 443 }],
    blocked: [{ host: 'www.googletagmanager.com', port: 443, count: 3 }],
    overlay: false,
  };

  it('opens on a session and answers with its lists', () => {
    expect(params('review.browser.open').parse({ sessionId: 's1' })).toEqual({ sessionId: 's1' });
    expect(results('review.browser.open').parse(browser)).toEqual(browser);
  });

  it('navigates only to http and https URLs without a user name', () => {
    const navigate = params('review.browser.navigate');
    for (const to of ['back', 'forward', 'reload', { url: 'https://staging.acme.dev/' }])
      expect(navigate.safeParse({ browserId: 'b1', to }).success, JSON.stringify(to)).toBe(true);
    for (const url of [
      'file:///etc/passwd',
      'javascript:alert(1)',
      'devtools://devtools/bundled/inspector.html',
      'https://ana:secret@staging.acme.dev/',
      `https://acme.dev/${'x'.repeat(2_048)}`,
    ])
      expect(navigate.safeParse({ browserId: 'b1', to: { url } }).success, url.slice(0, 40)).toBe(false);
  });

  it('allows a named host or an address on a port, and nothing else', () => {
    const allow = params('review.browser.allow');
    for (const host of ['fonts.bunny.net', '10.0.0.5', 'localhost', 'pr-128.shop.localhost'])
      expect(allow.safeParse({ browserId: 'b1', host, port: 443, remember: false }).success, host).toBe(true);
    for (const [host, port] of [
      ['https://evil.dev', 443],
      ['evil.dev/path', 443],
      ['evil.dev', 0],
      ['evil.dev', 65_536],
      ['', 443],
    ] as const)
      expect(
        allow.safeParse({ browserId: 'b1', host, port, remember: false }).success,
        `${host}:${port}`,
      ).toBe(false);
  });

  it('overlays a picked image as base64, or turns the overlay off', () => {
    const overlay = params('review.browser.overlay');
    const on = {
      browserId: 'b1',
      image: 'iVBORw0KGgo=',
      opacity: 0.5,
      offset: { x: 0, y: -12 },
      follow: true,
    };
    expect(overlay.safeParse(on).success).toBe(true);
    expect(overlay.safeParse({ browserId: 'b1', off: true }).success).toBe(true);
    for (const bad of [
      { ...on, opacity: 1 },
      { ...on, opacity: 0 },
      { ...on, offset: { x: 5_000, y: 0 } },
      { ...on, image: 'not base64!' },
      { ...on, blend: 'multiply' },
      { ...on, visible: 'no' },
    ])
      expect(overlay.safeParse(bad).success).toBe(false);
  });

  it('blends the mock-up normally or by difference, and shows or hides it, defaulting to normal and shown', () => {
    const on = {
      browserId: 'b1',
      image: 'iVBORw0KGgo=',
      opacity: 0.5,
      offset: { x: 0, y: 0 },
      follow: false,
    };
    // The core passes both on to main with the sniffed type.
    for (const [schema, shown] of [
      [params('review.browser.overlay'), on],
      [MAIN_METHODS['main.reviewWindow.overlay'].params, { ...on, mime: 'image/png' }],
    ] as const) {
      expect(schema.parse(shown)).toMatchObject({ blend: 'normal', visible: true });
      expect(schema.parse({ ...shown, blend: 'difference', visible: false })).toMatchObject({
        blend: 'difference',
        visible: false,
      });
    }
    expect(OVERLAY_BLENDS).toEqual(['normal', 'difference']);
  });

  it('tells the opening window what changed in it', () => {
    const changed = CORE_EVENTS['review.browser.changed'];
    expect(changed.routing).toBe('origin');
    expect(
      changed.payload.safeParse({ browserId: 'b1', reason: 'blocked', host: 'evil.dev', port: 443 }).success,
    ).toBe(true);
    expect(changed.payload.safeParse({ browserId: 'b1', reason: 'hacked' }).success).toBe(false);
  });
});

describe('captures (plan §3.1.6, the capture spec §3.3)', () => {
  const request = {
    method: 'GET',
    url: 'http://pr-128.shop.localhost:8180/orders?page=…',
    type: 'document',
    status: 200,
    mime: 'text/html',
    bytes: 1_204,
    ms: 41,
    failed: null,
    blocked: false,
    requestId: 'r_0192f3a47b2c7d4e8f901a2b3c4d5e6f',
  };

  it("joins a request to the router's capture by its X-Request-Id, in the r_ pattern only", () => {
    expect(CaptureRequestSchema.parse(request).requestId).toBe(request.requestId);
    expect(CaptureRequestSchema.parse({ ...request, requestId: null }).requestId).toBeNull();
    const withoutId: Record<string, unknown> = { ...request };
    delete withoutId['requestId'];
    expect(CaptureRequestSchema.parse(withoutId).requestId).toBeNull();
    for (const requestId of [
      'abc',
      `r_${'0'.repeat(31)}a`, // not a UUIDv7
      'r_0192F3A47B2C7D4E8F901A2B3C4D5E6F',
      `r_${'0'.repeat(64)}`,
      'a_0192f3a47b2c7d4e8f901a2b3c4d5e6f', // the app's own: never on a response
    ])
      expect(CaptureRequestSchema.safeParse({ ...request, requestId }).success, requestId).toBe(false);
  });

  it('keeps at most 500 console entries and 500 requests, each bounded', () => {
    const capture = {
      id: 'c1',
      sessionId: 's1',
      stepId: 'refunds',
      evidenceId: 'e1',
      sha,
      url: request.url,
      console: [
        {
          level: 'error',
          text: 'Uncaught TypeError',
          source: { url: 'http://x.localhost/app.js', line: 3 },
          at: '2026-10-27T10:00:00.000Z',
        },
      ],
      network: [request],
      dropped: { console: 0, network: 0 },
      createdAt: '2026-10-27T10:00:00.000Z',
    };
    expect(ReviewCaptureSchema.parse(capture)).toMatchObject({ stepId: 'refunds' });
    expect(
      ReviewCaptureSchema.safeParse({
        ...capture,
        network: Array.from({ length: CAPTURE_LIMITS.requests + 1 }, () => request),
      }).success,
    ).toBe(false);
    expect(
      ReviewCaptureSchema.safeParse({
        ...capture,
        console: [{ ...capture.console[0], text: 'x'.repeat(CAPTURE_LIMITS.text + 1) }],
      }).success,
    ).toBe(false);
  });

  it('captures a step through the window, and lists, reads and removes captures by id', () => {
    expect(params('review.browser.capture').parse({ browserId: 'b1', stepId: 'refunds' })).toBeTruthy();
    expect(params('review.browser.capture').safeParse({ browserId: 'b1', stepId: 'Refunds!' }).success).toBe(
      false,
    );
    for (const name of ['review.captures.get', 'review.captures.remove'] as const)
      expect(params(name).parse({ captureId: 'c1' })).toEqual({ captureId: 'c1' });
  });
});

describe('GitLab sign-offs (plan §3.3.5)', () => {
  it('blocks Approve on a moved head where approvals are pinned to it', () => {
    const session = { mine: false, steps: [step({ result: 'pass' })], testedSha: sha, headSha: head };
    expect(verdictBlocks(session).approve).toBeNull();
    expect(verdictBlocks(session, { approvalPinnedToHead: true }).approve).toBe('headMoved');
    expect(verdictBlocks({ ...session, headSha: sha }, { approvalPinnedToHead: true }).approve).toBeNull();
  });

  it('previews every call a GitLab sign-off makes', () => {
    const preview = SubmitPreviewSchema.parse({
      previewHash: 'c'.repeat(64),
      testedSha: sha,
      headSha: sha,
      review: { event: 'REQUEST_CHANGES', body: 'Totals are off' },
      record: { kind: 'status', context: 'QA', state: 'failure', description: '1 of 7 failed · base main' },
      comment: { mode: 'update', body: 'Totals are off' },
      warnings: ['approvalWithdrawn'],
      externalCheck: { name: 'QA', status: 'failed' },
      unapprove: true,
    });
    expect(preview.externalCheck).toEqual({ name: 'QA', status: 'failed' });
  });

  it('records the external check a sign-off answered', () => {
    expect(
      ReviewSubmissionSchema.parse({
        id: 'u1',
        sessionId: 's1',
        verdict: 'approve',
        sha,
        state: 'posted',
        review: null,
        record: { kind: 'status', id: '9', url: null },
        comment: null,
        error: null,
        at: '2026-10-27T10:00:00.000Z',
        external: { id: '41', url: null },
      }).external,
    ).toEqual({ id: '41', url: null });
  });

  it('warns that a GitLab project keeps approvals after new commits', () => {
    expect(PREFLIGHT_WARNINGS).toContain('approvalsKept');
  });
});

describe('the gate across a range (plan §3.4)', () => {
  it('asks about the pull requests since a live commit', () => {
    expect(ApprovalQuerySchema.parse({ repository, sha: head, since: sha })).toMatchObject({ since: sha });
    expect(ApprovalQuerySchema.safeParse({ repository, sha: head, since: 'main' }).success).toBe(false);
    for (const reason of ['rangeUnknown', 'rangeTooLarge', 'unreviewedCommits'])
      expect(APPROVAL_REASONS).toContain(reason);
  });

  it('lists each pull request of the range with its state, at most 30', () => {
    const status = {
      repository,
      sha: head,
      state: 'pending',
      reason: 'unreviewedCommits',
      mode: 'required',
      summary: 'QA: 2 pull requests since aaaaaaa: 1 approved, 1 commit without a pull request',
      pull: null,
      record: null,
      approvedBy: null,
    };
    expect(ApprovalStatusSchema.parse(status).range).toBeNull();
    const pull = {
      number: 128,
      title: 'Add bulk refunds',
      url: 'https://github.com/acme/shop/pull/128',
      state: 'approved',
      reason: null,
    };
    const range = { since: sha, pulls: [pull], unreviewed: 1, truncated: false };
    expect(ApprovalStatusSchema.parse({ ...status, range }).range).toEqual(range);
    expect(
      ApprovalStatusSchema.safeParse({
        ...status,
        range: { ...range, pulls: Array.from({ length: RANGE_PULLS_MAX + 1 }, () => pull) },
      }).success,
    ).toBe(false);
  });
});

describe("main's side of the review window (plan §3.1.8, §6.6)", () => {
  const open = MAIN_METHODS['main.reviewWindow.open'].params;
  const window = {
    browserId: 'b1',
    ownerWindowId: 'w1',
    title: 'acme/shop #128',
    url: 'http://pr-128.shop.localhost:8180/',
    proxy: { port: 51_234, username: 'b1', password: 'x'.repeat(43) },
    loopback: ['pr-128.shop.localhost:8180'],
    hosts: [{ host: 'fonts.bunny.net', port: 443 }],
  };

  it('opens a window on an http(s) URL behind its proxy', () => {
    expect(open.parse(window)).toEqual(window);
    for (const bad of [
      { ...window, url: 'file:///etc/passwd' },
      { ...window, proxy: { ...window.proxy, port: 0 } },
      { ...window, proxy: { ...window.proxy, password: 'short' } },
      { ...window, loopback: ['pr-128.shop.localhost'] },
    ])
      expect(open.safeParse(bad).success).toBe(false);
  });

  it("bounds what main's capture answers before the core redacts it", () => {
    const capture = MAIN_METHODS['main.reviewWindow.capture'].result;
    const answer = {
      png: 'iVBORw0KGgo=',
      url: window.url,
      title: 'Orders',
      console: [],
      network: [],
      dropped: { console: 0, network: 0 },
    };
    expect(capture.parse(answer)).toEqual(answer);
    const entry = { level: 'log', text: 'x', source: null, at: '2026-10-27T10:00:00.000Z' };
    expect(
      capture.safeParse({
        ...answer,
        console: Array.from({ length: CAPTURE_LIMITS.mainEntries + 1 }, () => entry),
      }).success,
    ).toBe(false);
  });

  it('tells the core what happened in a window', () => {
    const changed = MAIN_EVENTS['main.reviewWindow.changed'].payload;
    expect(changed.safeParse({ browserId: 'b1', reason: 'captureRequested' }).success).toBe(true);
    expect(changed.safeParse({ browserId: 'b1', reason: 'navigated', url: window.url }).success).toBe(true);
    expect(
      changed.safeParse({ browserId: 'b1', reason: 'navigated', url: 'javascript:alert(1)' }).success,
    ).toBe(false);
  });
});

describe('the contract review of #342', () => {
  it('previews and records every call a GitLab withdrawal makes (item 1)', () => {
    const preview = WithdrawPreviewSchema.parse({
      previewHash: 'c'.repeat(64),
      sha,
      record: { kind: 'status', context: 'QA', state: 'failure', description: 'Base changed: test again' },
    });
    expect(preview).toMatchObject({ externalCheck: null, unapprove: false });
    expect(
      WithdrawPreviewSchema.parse({
        ...preview,
        externalCheck: { name: 'QA', status: 'failed' },
        unapprove: true,
      }).externalCheck,
    ).toEqual({ name: 'QA', status: 'failed' });
    expect(
      WithdrawPreviewSchema.safeParse({ ...preview, externalCheck: { name: 'QA', status: 'passed' } })
        .success,
    ).toBe(false);
    const record = WithdrawRecordSchema.parse({ record: { kind: 'status', id: '9', url: null } });
    expect(record).toEqual({
      record: { kind: 'status', id: '9', url: null },
      external: null,
      unapproved: null,
    });
    expect(
      WithdrawRecordSchema.parse({ ...record, external: { id: '41', url: null }, unapproved: false })
        .unapproved,
    ).toBe(false);
  });

  it('records whether a sign-off withdrew the approval, so Retry the rest can tell (item 1)', () => {
    const submission = {
      id: 'u1',
      sessionId: 's1',
      verdict: 'requestChanges',
      sha,
      state: 'partial',
      review: null,
      record: null,
      comment: null,
      error: null,
      at: '2026-10-27T10:00:00.000Z',
    };
    expect(ReviewSubmissionSchema.parse(submission).unapproved).toBeNull();
    expect(ReviewSubmissionSchema.parse({ ...submission, unapproved: false }).unapproved).toBe(false);
  });

  it('takes IPv4 only as a dotted quad, and no name ending in a number (item 3)', () => {
    const allow = params('review.browser.allow');
    const ok = (host: string) =>
      allow.safeParse({ browserId: 'b1', host, port: 443, remember: false }).success;
    for (const host of ['10.0.0.5', '0.0.0.0', '255.255.255.255', 'fonts.bunny.net', 'localhost', '[::1]'])
      expect(ok(host), host).toBe(true);
    for (const host of ['2130706433', '0x7f.1', '127.1', '0177.0.0.1', '999.1.1.1', 'a.0x7f', 'shop.123'])
      expect(ok(host), host).toBe(false);
    for (const url of [
      'http://2130706433/',
      'http://0x7f.1/',
      'http://127.1:8180/',
      'https://0177.0.0.1/',
      'http://999.1.1.1/',
    ])
      expect(TargetUrlSchema.safeParse(url).success, url).toBe(false);
    for (const url of [
      'http://127.0.0.1:8180/',
      'https://Staging.Acme.dev/x?y=1',
      'http://[::1]:8180/',
      'http://pr-1.shop.localhost:8180',
    ])
      expect(TargetUrlSchema.safeParse(url).success, url).toBe(true);
  });

  it('takes any HTTP method token of 1 to 32 characters (item 4)', () => {
    const request = {
      url: 'http://x.localhost/',
      type: 'xhr',
      status: 200,
      mime: null,
      bytes: null,
      ms: null,
      failed: null,
      blocked: false,
    };
    for (const method of ['GET', 'patch', 'M-SEARCH', 'PROPFIND'])
      expect(CaptureRequestSchema.safeParse({ ...request, method }).success, method).toBe(true);
    for (const method of ['', 'GET POST', 'x'.repeat(33), 'GET\n'])
      expect(CaptureRequestSchema.safeParse({ ...request, method }).success, method).toBe(false);
  });

  it('accepts since: null, so the approval view can show an unknown range (item 6)', () => {
    expect(ApprovalQuerySchema.safeParse({ repository, sha: head, since: null }).success).toBe(true);
  });

  it('names its refusals (item 8)', () => {
    expect(BROWSER_REFUSALS).toEqual(['notCovered', 'noTarget', 'tooMany', 'noPersona', 'noBase']);
    expect(EXPLORE_REFUSALS).toEqual(['notExploratory', 'superseded', 'tooMany', 'exploratory']);
  });
});

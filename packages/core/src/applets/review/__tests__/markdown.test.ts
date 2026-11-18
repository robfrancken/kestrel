import { brand } from '@suite/brand';
import {
  POSTED_BODY_MAX,
  SUMMARY_COMMENT_MARKER,
  type ReviewSession,
  type ReviewStep,
  type StepResult,
} from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { quiet, signOffText, tally, testerLine } from '../markdown';
import { sha, shop } from './fakes';

// Review design §3.5: what a sign-off posts. Tables are escaped, HTML can't get in, a mention in repository text never
// pings anyone (the tester's own words keep theirs), the tester's steps and the checklist's source are named, and every
// body stays below GitHub's limit.

const ZWNJ = '‌';

const step = (
  id: string,
  title: string,
  result: StepResult | null,
  extra: Partial<ReviewStep> = {},
): ReviewStep => ({
  id,
  title,
  detail: null,
  paths: [],
  addedByTester: false,
  fromPullRequest: false,
  retest: false,
  previous: null,
  evidence: 0,
  roles: [],
  captures: 0,
  result,
  note: '',
  ...extra,
});

const session = (patch: Partial<ReviewSession> = {}): ReviewSession => ({
  id: 's1',
  repository: shop,
  number: 128,
  title: 'Add bulk refunds',
  author: 'bob',
  mine: false,
  baseRef: 'main',
  currentBaseRef: 'main',
  testedSha: `3f2a1c0${sha('a').slice(7)}`,
  headSha: `3f2a1c0${sha('a').slice(7)}`,
  checklist: {
    kind: 'file',
    id: 'smoke',
    name: 'Smoke test',
    check: 'QA',
    source: { ref: 'main', sha: 'blob' },
  },
  steps: [
    step('a', 'Sign in', 'pass'),
    step('b', 'Refund', 'pass'),
    step('c', 'Totals', 'pass'),
    step('d', 'Email', 'pass'),
    step('e', 'Export', 'pass'),
    step('f', 'Print', 'pass'),
    step('g', 'Dark mode', 'na'),
  ],
  target: { kind: 'url', url: 'https://staging.acme.test/orders' },
  environment: { os: 'macOS 26', browser: 'Safari' },
  projectId: null,
  environmentKey: null,
  state: 'open',
  submissions: [],
  updatedFrom: null,
  mode: 'qa',
  explore: null,
  createdAt: '2026-10-21T10:00:00.000Z',
  updatedAt: '2026-10-21T10:00:00.000Z',
  ...patch,
});

const text = (s: ReviewSession, extra: Partial<Parameters<typeof signOffText>[0]> = {}) =>
  signOffText({
    session: s,
    account: { login: 'ana', auth: 'app' },
    capabilities: { checkRuns: true, requestChanges: true },
    verdict: 'approve',
    summary: '',
    history: [],
    ...extra,
  });

describe('signOffText', () => {
  it('heads every part with the verdict, the tested commit and the tally', () => {
    const posted = text(session());
    expect(posted.review.event).toBe('APPROVE');
    expect(posted.review.body.split('\n')[0]).toBe('**Approved** · Tested 3f2a1c0 · 6 of 7 passed · 1 N/A');
    expect(posted.record).toMatchObject({
      kind: 'checkRun',
      name: 'QA',
      conclusion: 'success',
      title: '6 of 7 passed · 1 N/A',
    });
    expect(posted.comment.body.startsWith(`${SUMMARY_COMMENT_MARKER}\n**Approved** · Tested 3f2a1c0`)).toBe(
      true,
    );
  });

  it("names the checklist's source, the tester, the environment and the target in everything posted", () => {
    const posted = text(session());
    const record = posted.record.kind === 'checkRun' ? posted.record.summary : '';
    for (const body of [posted.review.body, record, posted.comment.body]) {
      expect(body).toContain("Checklist: Smoke test, from the team's project file on main");
      expect(body).toContain('Tested by @ana on macOS 26 · Safari, at https://staging.acme.test/orders');
    }
    expect(record).toContain(brand.name);
    expect(
      text(session({ checklist: { ...session().checklist, kind: 'builtIn', source: null } })).review.body,
    ).toContain('Checklist: Smoke test (built-in)');
    expect(
      text(session({ checklist: { kind: 'adhoc', id: null, name: 'Quick', check: 'QA', source: null } }))
        .review.body,
    ).toContain('Checklist: Quick (added by the tester)');
  });

  it('says which personas the review windows signed in as, under the tester (Phase 3 plan §3.6)', () => {
    const posted = text(session(), { personas: ['Admin'] });
    const record = posted.record.kind === 'checkRun' ? posted.record.summary : '';
    for (const body of [posted.review.body, record, posted.comment.body])
      expect(body).toContain('Safari, at https://staging.acme.test/orders\nTested as Admin (persona)');
    expect(text(session(), { personas: ['Admin', 'Support @ops'] }).review.body).toContain(
      'Tested as Admin, Support @\u200cops (personas)',
    );
    expect(text(session()).review.body).not.toContain('Tested as');
  });

  it("lists the failing and blocked steps with their notes in the review, after the tester's summary", () => {
    const posted = text(
      session({
        steps: [
          step('a', 'Refund two orders', 'fail', { note: 'Second\nstays paid' }),
          step('b', 'Export', 'blocked'),
          step('c', 'Print', 'pass'),
          step('d', 'Totals', null, { addedByTester: true }),
        ],
      }),
      { verdict: 'requestChanges', summary: 'Nearly there, @bob.' },
    );
    expect(posted.review.event).toBe('REQUEST_CHANGES');
    expect(posted.review.body).toContain(
      '**Changes requested** · Tested 3f2a1c0 · 1 of 4 passed · 1 failed · 1 blocked · 1 not tested',
    );
    expect(posted.review.body).toContain('Nearly there, @bob.');
    expect(posted.review.body).toContain(
      '- Failed: Refund two orders — Second stays paid\n- Blocked: Export',
    );
    expect(posted.comment.body).toContain('| Totals · *Added by the tester* | Not tested |  |');
  });

  it('escapes tables and HTML, and neutralises mentions in repository text only', () => {
    const posted = text(
      session({
        checklist: {
          kind: 'file',
          id: 'smoke',
          name: 'Ping @team',
          check: 'QA',
          source: { ref: 'main', sha: 'b' },
        },
        steps: [
          step('a', 'Ask @ana | <b>bold</b> \\ done', 'pass', { note: 'see <script> | @cy' }),
          step('b', 'Mine for @dee', 'pass', { addedByTester: true }),
        ],
      }),
      { summary: 'Thanks @bob <3' },
    );
    const body = posted.comment.body;
    expect(body).toContain(
      `| Ask @${ZWNJ}ana \\| &lt;b>bold&lt;/b> \\\\ done | Passed | see &lt;script> \\| @${ZWNJ}cy |`,
    );
    expect(body).toContain(`Checklist: Ping @${ZWNJ}team`);
    expect(body).toContain('| Mine for @dee · *Added by the tester* |');
    expect(posted.review.body).toContain('Thanks @bob &lt;3');
    // Only the marker itself opens an HTML comment.
    expect(body.split('<!--')).toHaveLength(2);
  });

  // Hunt 6, design call 13: the tester's notes, like a finding's description, link and ping no one.
  it('writes #77 and @bob in a note so GitHub neither links nor notifies, in the review, check run and comment', () => {
    expect(testerLine('see #77, ask @bob')).toBe(`see #${ZWNJ}77, ask @${ZWNJ}bob`);
    const posted = text(
      session({ steps: [step('a', 'Refund two orders', 'fail', { note: 'Same as #77, ask @bob' })] }),
      { verdict: 'requestChanges', summary: 'Over to you, @bob.' },
    );
    const record = posted.record.kind === 'checkRun' ? posted.record.summary : '';
    for (const body of [posted.review.body, record, posted.comment.body]) {
      expect(body).toContain(`Same as #${ZWNJ}77, ask @${ZWNJ}bob`);
      expect(body).not.toMatch(/#77|@bob\b(?!\.)/);
    }
    // The summary is the tester's message to the team: its mentions stay.
    expect(posted.review.body).toContain('Over to you, @bob.');
  });

  // Hunt 6, design call 16: the check run and the comment list the findings filed in the session.
  it('lists the findings filed in the session in the check run and the comment, with their steps and posts', () => {
    const posted = text(session({ steps: [step('a', 'Sign in', 'pass'), step('b', 'Refund', 'fail')] }), {
      findings: [
        { title: 'Refund fails for #77', stepId: 'b', posted: [] },
        {
          title: 'Totals off',
          stepId: 'b',
          posted: [
            { as: 'issue', url: 'https://github.com/acme/shop/issues/140', at: '2026-10-21T10:05:00.000Z' },
          ],
        },
      ],
    });
    const record = posted.record.kind === 'checkRun' ? posted.record.summary : '';
    for (const body of [record, posted.comment.body])
      expect(body).toContain(
        [
          '**Findings filed in this session** (2)',
          `- Refund fails for #${ZWNJ}77 · step 2, Refund`,
          '- Totals off · step 2, Refund · posted as an issue: https://github.com/acme/shop/issues/140',
        ].join('\n'),
      );
    expect(posted.review.body).not.toContain('Findings');
    expect(text(session()).comment.body).not.toContain('Findings');
  });

  it("never posts a target URL's query or fragment", () => {
    const posted = text(
      session({ target: { kind: 'url', url: 'https://staging.acme.test/orders?token=s3cret#t=1' } }),
    );
    const record = posted.record.kind === 'checkRun' ? posted.record.summary : '';
    for (const body of [posted.review.body, record, posted.comment.body]) {
      expect(body).toMatch(/at https:\/\/staging\.acme\.test\/orders(?:\n|$)/);
      expect(body).not.toContain('s3cret');
    }
  });

  // Review Phase 3 plan §3.5 (2.74.0): an image is named by its reference and the digest's first 12 hex.
  it('names an image target and the commit it was built from', () => {
    const digest = `sha256:${'ab12cd34ef56'}${'0'.repeat(52)}`;
    const posted = text(
      session({ target: { kind: 'image', reference: 'ghcr.io/acme/shop', digest, siteId: null } }),
    );
    expect(posted.comment.body).toContain(
      'Tested by @ana on macOS 26 · Safari, on the image ghcr.io/acme/shop@sha256:ab12cd34ef56… built from 3f2a1c0',
    );
  });

  it('posts a commit status signed in with a token, and nothing for Comment only', () => {
    const token = { login: 'ana', auth: 'token' as const };
    expect(text(session(), { account: token }).record).toEqual({
      kind: 'status',
      context: 'QA',
      state: 'success',
      description: '6 of 7 passed · 1 N/A · base main',
    });
    expect(text(session(), { account: token, verdict: 'requestChanges' }).record).toMatchObject({
      state: 'failure',
    });
    expect(text(session(), { account: token, verdict: 'comment' }).record).toEqual({ kind: 'none' });
    expect(text(session(), { verdict: 'comment' })).toMatchObject({
      review: { event: 'COMMENT' },
      record: { kind: 'checkRun', conclusion: 'neutral' },
    });
  });

  it("keeps a short history of the tester's earlier sign-offs in the summary comment", () => {
    const posted = text(session(), {
      history: [
        { verdict: 'requestChanges', sha: sha('9'), at: '2026-10-20T15:00:00.000Z' },
        { verdict: 'comment', sha: sha('8'), at: '2026-10-19T15:00:00.000Z' },
      ],
    });
    expect(posted.comment.body).toContain(
      '**Earlier sign-offs**\n- Changes requested on 9999999, 2026-10-20\n- Commented on 8888888, 2026-10-19',
    );
    expect(posted.review.body).not.toContain('Earlier sign-offs');
  });

  it('caps every body below GitHub’s limit, saying how many steps were left out', () => {
    const steps = Array.from({ length: 200 }, (_, i) =>
      step(`s${i}`, `Step ${i}`, 'fail', { note: 'n'.repeat(3_990) }),
    );
    const posted = text(session({ steps }), { verdict: 'requestChanges', summary: '<'.repeat(4_000) });
    const record = posted.record.kind === 'checkRun' ? posted.record.summary : '';
    for (const body of [posted.review.body, record, posted.comment.body]) {
      expect(body.length).toBeLessThanOrEqual(POSTED_BODY_MAX);
      expect(body).toMatch(/… and \d+ more steps/);
    }
    expect(posted.comment.body).toContain('Tested by @ana');
  });
});

describe('tally', () => {
  it('counts what was answered', () => {
    expect(tally({ total: 7, pass: 6, fail: 0, blocked: 0, na: 1 })).toBe('6 of 7 passed · 1 N/A');
    expect(tally({ total: 3, pass: 0, fail: 0, blocked: 0, na: 0 })).toBe('0 of 3 passed · 3 not tested');
  });
});

// Review Phase 2 plan §3.1, §3.2, §3.4 and §3.6 (PR 3): the base, carried results, the pull request's checkboxes and
// the evidence counts in what is posted.
describe('signOffText, Phase 2', () => {
  const tested = `3f2a1c0${sha('a').slice(7)}`;
  const recordOf = (posted: ReturnType<typeof text>) =>
    posted.record.kind === 'checkRun' ? posted.record.summary : '';

  it('names the base in every part', () => {
    const posted = text(session());
    for (const body of [posted.review.body, recordOf(posted), posted.comment.body])
      expect(body).toContain('Base: main');
  });

  it("ends the check run's summary with the base marker: the head unquoted, the base JSON with < and > escaped", () => {
    expect(recordOf(text(session())).split('\n').at(-1)).toBe(
      `<!-- suite:review-check v1 base="main" head=${tested} -->`,
    );
    const odd = recordOf(text(session({ baseRef: 'rel"ease\\x-->y<z' })))
      .split('\n')
      .at(-1)!;
    expect(odd).toBe(
      `<!-- suite:review-check v1 base="rel\\"ease\\\\x--\\u003ey\\u003cz" head=${tested} -->`,
    );
    // One HTML comment: nothing in the base can close it early.
    expect(odd.indexOf('-->')).toBe(odd.length - 3);
  });

  it("adds the base to a commit status's description when it fits GitHub's 140 characters, else leaves it out", () => {
    const token = { login: 'ana', auth: 'token' as const };
    expect(text(session(), { account: token }).record).toMatchObject({
      kind: 'status',
      description: '6 of 7 passed · 1 N/A · base main',
    });
    const long = text(session({ baseRef: `release/${'x'.repeat(130)}` }), { account: token }).record;
    expect(long).toMatchObject({ kind: 'status', description: '6 of 7 passed · 1 N/A' });
  });

  it('marks carried results and steps to re-test, and says where the session was updated from', () => {
    const previous = { sha: sha('b'), result: 'pass' as const, note: '' };
    const s = session({
      updatedFrom: { sessionId: 's0', sha: sha('b'), comparison: 'ahead' },
      steps: [
        step('a', 'Sign in', 'pass', { previous }),
        step('b', 'Refund', null, { retest: true, previous }),
        step('c', 'Totals', 'fail', { note: 'Off by one' }),
      ],
    });
    const posted = text(s, { verdict: 'requestChanges' });
    for (const body of [recordOf(posted), posted.comment.body]) {
      expect(body).toContain('| Sign in | Passed (carried from bbbbbbb) |');
      expect(body).toContain('| Refund | To re-test |');
      expect(body).toContain('| Totals | Failed | Off by one |');
    }
    for (const body of [posted.review.body, recordOf(posted), posted.comment.body])
      expect(body).toContain('Updated from bbbbbbb: 2 of 3 steps tested again');
  });

  it("labels the pull request's checkboxes, and quiets their mentions and HTML (review focus 4)", () => {
    const s = session({
      steps: [
        step('pr-check', '@acme/qa check <img src=x onerror=alert(1)>', 'fail', {
          fromPullRequest: true,
          note: 'Broken',
        }),
      ],
    });
    const posted = text(s, { verdict: 'requestChanges' });
    for (const body of [posted.review.body, recordOf(posted), posted.comment.body]) {
      expect(body).toContain(
        `@${ZWNJ}acme/qa check &lt;img src=x onerror=alert(1)> · *From the pull request*`,
      );
      expect(body).not.toContain('<img');
      expect(body).not.toMatch(/(^|[^‌])@acme/);
    }
  });

  it('posts no link, image, autolink or reference from repository text (security review of #301)', () => {
    const posted = text(
      session({
        checklist: {
          kind: 'file',
          id: 'smoke',
          name: 'See [docs](https://evil.example)',
          check: 'QA',
          source: { ref: 'main', sha: 'b' },
        },
        steps: [
          step('img', '![](https://evil.example/x.png) or WWW.evil.example', 'fail'),
          step('pr-ref', 'Fixes #12 and acme/shop#3, see GH-4', 'fail', { fromPullRequest: true }),
          step('mine', 'My [link](https://ok.example) #5', 'fail', { addedByTester: true }),
          step('ai', 'Ask @bob, see [docs](https://evil.example) #9', 'fail', {
            addedByTester: true,
            suggested: true,
          }),
        ],
      }),
      { verdict: 'requestChanges' },
    );
    for (const body of [posted.review.body, recordOf(posted), posted.comment.body]) {
      expect(body).toContain(`\\!\\[\\](https:${ZWNJ}//evil.example/x.png) or WWW${ZWNJ}.evil.example`);
      expect(body).toContain(
        `Fixes #${ZWNJ}12 and acme/shop#${ZWNJ}3, see GH${ZWNJ}-4 · *From the pull request*`,
      );
      // The tester's own text is theirs: posted as written.
      expect(body).toContain('My [link](https://ok.example) #5 · *Added by the tester*');
      // Plan §3.2.4: a suggestion came from AI reading the pull request, so it mentions and links nothing.
      expect(body).toContain(
        `Ask @${ZWNJ}bob, see \\[docs\\](https:${ZWNJ}//evil.example) #${ZWNJ}9 · *Added by the tester (suggested)*`,
      );
    }
    expect(posted.comment.body).toContain(`Checklist: See \\[docs\\](https:${ZWNJ}//evil.example)`);
  });

  it("counts each step's screenshots, kept by the tester and never uploaded", () => {
    const s = session({
      steps: [step('a', 'Sign in', 'pass', { evidence: 2 }), step('b', 'Refund', 'pass', { evidence: 1 })],
    });
    const posted = text(s);
    for (const body of [recordOf(posted), posted.comment.body]) {
      expect(body).toContain('| Sign in | Passed | 2 screenshots kept by @ana |');
      expect(body).toContain('| Refund | Passed | 1 screenshot kept by @ana |');
    }
  });

  // Review Phase 3 plan §3.2.3 (PR 9).
  it('says the mode a session was tested in, other than QA', () => {
    for (const body of Object.values(bodies(text(session({ mode: 'product' })))))
      expect(body).toContain('Tested in product mode');
    for (const body of Object.values(bodies(text(session())))) expect(body).not.toMatch(/Tested in \w+ mode/);
  });

  it('posts no check run or status for a session that left steps out, and says how many', () => {
    for (const auth of ['app', 'token'] as const) {
      const posted = text(session({ mode: 'design' }), { leftOut: 3, account: { login: 'ana', auth } });
      expect(posted.record).toEqual({ kind: 'none' });
      expect(posted.comment.body).toContain(
        'Tested in design mode · 3 steps for QA weren’t in this session, so no QA check is posted',
      );
    }
  });
});

describe('capture counts (review Phase 3 plan §3.1.6)', () => {
  it('counts each step’s captures, their console errors and failed requests, and nothing else', () => {
    const posted = text(session({ steps: [step('a', 'Sign in', 'pass'), step('b', 'Refund', 'pass')] }), {
      captures: new Map([
        ['a', { captures: 1, errors: 2, failed: 1 }],
        ['b', { captures: 2, errors: 0, failed: 0 }],
      ]),
    });
    for (const body of [bodies(posted).record, posted.comment.body]) {
      expect(body).toContain('| Sign in | Passed | 1 capture: 2 console errors, 1 failed request |');
      expect(body).toContain('| Refund | Passed | 2 captures |');
    }
  });
});

const bodies = (posted: ReturnType<typeof signOffText>) => ({
  review: posted.review.body,
  record: posted.record.kind === 'checkRun' ? posted.record.summary : '',
  comment: posted.comment.body,
});

// Security review of #369: GitLab's own references in repository text and notes, on both hosts (the escapes read the
// same on GitHub). test/review/gitlab/explore.test.ts checks them through GitLab's client too.
describe('GitLab references in quiet text', () => {
  const HOSTILE =
    'See ~bug and %v1, $12, ^up, ~"needs info" &3 !12 in 3f2a1c0d and 0123456789abcdef0123456789abcdef01234567';

  for (const github of [true, false])
    it(`neutralises labels, milestones, snippets, epics, merge requests and commit SHAs (${github ? 'GitHub' : 'GitLab'})`, () => {
      const s = session({ steps: [step('a', HOSTILE, 'pass'), step('b', 'Refund', 'pass')] });
      const body = text(s, { capabilities: { checkRuns: github, requestChanges: github } }).comment.body;
      expect(body).toContain('\\~bug');
      expect(body).toContain('\\%v1');
      expect(body).toContain('\\$12');
      expect(body).toContain('\\^up');
      expect(body).toContain('\\~"needs info"');
      expect(body).toContain(`&${ZWNJ}3`);
      expect(body).toContain(`\\!${ZWNJ}12`);
      // No run of seven or more hex characters is left whole: GitLab links one to a commit.
      const row = body.split('\n').find((line) => line.includes('See '))!;
      expect(row).not.toMatch(/[0-9a-f]{7}/i);
      expect(row.replaceAll(ZWNJ, '')).toContain('3f2a1c0d');
    });

  it('makes a GitLab quick action at the start of any line inert (review of #390)', () => {
    expect(quiet('/close')).toBe('\\/close');
    expect(quiet('Tested.\n/merge\n  \t/assign me\na/b')).toBe('Tested.\n\\/merge\n  \t\\/assign me\na/b');
  });

  it('leaves ordinary text as it was', () => {
    const plain = 'Refund 2 orders at 50% off in about 3 minutes, with $ amounts, a ^ caret and a & b';
    const body = text(session({ steps: [step('a', plain, 'pass')] })).comment.body;
    expect(body).toContain(plain);
  });
});

describe('a host without a review body (GitLab)', () => {
  const times = (body: string, part: string): number => body.split(part).length - 1;

  it('writes one note that says each thing once, with the tester’s summary (security review of #358)', () => {
    const s = session({
      steps: [step('a', 'Sign in', 'pass'), step('b', 'Refund', 'fail', { note: 'A 500' })],
    });
    const posted = text(s, {
      capabilities: { checkRuns: false, requestChanges: false },
      account: { login: 'ana', auth: 'token' },
      verdict: 'requestChanges',
      summary: 'Checked the refunds.',
    });
    const note = posted.comment.body;
    expect(note.startsWith(SUMMARY_COMMENT_MARKER)).toBe(true);
    for (const part of ['**Changes requested**', 'Checklist: Smoke test', 'Base: main', 'Tested by @ana'])
      expect(times(note, part), part).toBe(1);
    expect(note).toContain('Checked the refunds.');
    expect(note).toContain('| Refund | Failed | A 500 |');
    // GitHub's comment carries no summary: its review does.
    expect(text(s, { summary: 'Checked the refunds.' }).comment.body).not.toContain('Checked the refunds.');
  });
});

import {
  BROWSER_HOSTS_MAX,
  BROWSERS_MAX,
  CAPTURE_LIMITS,
  repoSlug,
  suiteError,
  type BrowserHost,
  type RepoRef,
  type ReviewBrowser,
  type ReviewCapture,
  type ReviewCaptureSummary,
  type ReviewEvidence,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { recordReviewVisit } from '#mock-core/runtime/capture';
import type { MockContext } from '#mock-core/runtime/define';
import type { MockState } from '#mock-core/runtime/state';
import { addEvidence, checkImage, TINY_PNG } from './evidence';
import { liveSession, mockReview, session } from './sessions';

// The review window in the mock (review Phase 3 plan §3.1): no window opens, but its state does. The page tries three
// hosts beyond the target, which are blocked until the tester allows them; a capture keeps a 1 × 1 screenshot and a
// canned console and network (an error, a failed request, and a request the router's capture can join by its id).
// Only the window that opened a review window drives it, one window per session, BROWSERS_MAX in all and
// BROWSER_HOSTS_MAX hosts each; plain http never leaves this machine. Nothing here posts anything.

interface MockBrowser {
  browser: ReviewBrowser;
  origin: OriginPort;
  repository: RepoRef;
}

interface MockBrowsers {
  open: Map<string, MockBrowser>;
  /** Hosts remembered per repository (`host/owner/name`). */
  remembered: Map<string, BrowserHost[]>;
}

const stores = new WeakMap<MockState, MockBrowsers>();

function browsers(mock: MockState): MockBrowsers {
  let found = stores.get(mock);
  if (!found) {
    found = { open: new Map(), remembered: new Map() };
    stores.set(mock, found);
  }
  return found;
}

/** What the page tries to reach beyond its target, as a real Laravel site would. */
const TRIED: BrowserHost[] = [
  { host: 'fonts.bunny.net', port: 443 },
  { host: 'www.googletagmanager.com', port: 443 },
  { host: 'js.stripe.com', port: 443 },
];

const repoKey = (repository: RepoRef): string => `${repository.host}/${repoSlug(repository)}`;
const isLoopbackHost = (host: string): boolean =>
  host === 'localhost' || host.endsWith('.localhost') || host.startsWith('127.') || host === '[::1]';
const sameHost = (a: BrowserHost) => (b: BrowserHost) => a.host === b.host && a.port === b.port;

/** The URL with each query value elided, as events and the strip show it. */
function elided(url: string): string {
  const parsed = new URL(url);
  for (const key of [...parsed.searchParams.keys()]) parsed.searchParams.set(key, '…');
  parsed.hash = '';
  return parsed.toString().replace(/%E2%80%A6/g, '…');
}

/** Plain http only to this machine: a non-loopback http: URL is refused like a host not allowed. */
function refuseHttpOffMachine(url: string): void {
  const parsed = new URL(url);
  if (parsed.protocol === 'http:' && !isLoopbackHost(parsed.hostname))
    throw suiteError(
      'INVALID_INPUT',
      `Plain http never leaves this machine: ${parsed.hostname} needs https`,
      {
        data: { reason: 'notCovered', host: parsed.hostname },
      },
    );
}

const tooMany = (what: string) =>
  suiteError('INVALID_INPUT', `At most ${what}`, { data: { reason: 'tooMany' } });

function hostOf(url: string): BrowserHost {
  const parsed = new URL(url);
  return { host: parsed.hostname, port: Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80)) };
}

/** The window, for the window that opened it only (NOT_FOUND otherwise, as sign-ins do). */
function owned(mock: MockState, browserId: string, origin: OriginPort): MockBrowser {
  const found = browsers(mock).open.get(browserId);
  if (!found || found.origin !== origin)
    throw suiteError('NOT_FOUND', `Review window ${browserId} not found`);
  return found;
}

const view = (found: MockBrowser): ReviewBrowser => structuredClone(found.browser);

export function openBrowser(
  mock: MockState,
  sessionId: string,
  ctx: Pick<MockContext, 'origin'>,
): ReviewBrowser {
  const s = liveSession(mock, sessionId);
  const url =
    s.target.kind === 'url'
      ? s.target.url
      : s.target.kind === 'site'
        ? `http://${s.target.branch}.${s.repository.name}.localhost:8180/`
        : null;
  if (url === null)
    throw suiteError('INVALID_INPUT', 'Choose where to test first: a site or a URL', {
      data: { reason: 'noTarget' },
    });
  refuseHttpOffMachine(url);
  // One window per session: opening it again answers the one that is open.
  const open = [...browsers(mock).open.values()];
  const existing = open.find((found) => found.browser.sessionId === s.id && found.origin === ctx.origin);
  if (existing) return view(existing);
  if (open.length >= BROWSERS_MAX) throw tooMany(`${BROWSERS_MAX} review windows open at once`);
  const target = hostOf(url);
  const remembered = browsers(mock).remembered.get(repoKey(s.repository)) ?? [];
  const browser: ReviewBrowser = {
    id: mock.id(),
    sessionId: s.id,
    url: elided(url),
    loopback: isLoopbackHost(target.host) ? [`${target.host}:${target.port}`] : [],
    hosts: isLoopbackHost(target.host) ? [...remembered] : [target, ...remembered],
    blocked: TRIED.filter((tried) => !remembered.some(sameHost(tried))).map((tried, n) => ({
      ...tried,
      count: 3 - n,
    })),
    overlay: false,
  };
  browsers(mock).open.set(browser.id, { browser, origin: ctx.origin, repository: s.repository });
  return structuredClone(browser);
}

export function navigateBrowser(
  mock: MockState,
  params: { browserId: string; to: 'back' | 'forward' | 'reload' | { url: string } },
  ctx: Pick<MockContext, 'origin' | 'emit'>,
): void {
  const found = owned(mock, params.browserId, ctx.origin);
  if (typeof params.to !== 'string') {
    refuseHttpOffMachine(params.to.url);
    const to = hostOf(params.to.url);
    const covered =
      found.browser.loopback.includes(`${to.host}:${to.port}`) || found.browser.hosts.some(sameHost(to));
    if (!covered)
      throw suiteError('INVALID_INPUT', `This window may not reach ${to.host}: allow it first`, {
        data: { reason: 'notCovered', host: to.host },
      });
    found.browser.url = elided(params.to.url);
  }
  ctx.emit('review.browser.changed', {
    browserId: found.browser.id,
    reason: 'navigated',
    url: found.browser.url,
  });
}

export function allowHost(
  mock: MockState,
  params: BrowserHost & { browserId: string; remember: boolean },
  ctx: Pick<MockContext, 'origin'>,
): ReviewBrowser {
  const found = owned(mock, params.browserId, ctx.origin);
  const host = { host: params.host, port: params.port };
  if (found.browser.hosts.length + found.browser.loopback.length >= BROWSER_HOSTS_MAX)
    throw tooMany(`${BROWSER_HOSTS_MAX} hosts per review window`);
  if (isLoopbackHost(host.host)) {
    const origin = `${host.host}:${host.port}`;
    if (!found.browser.loopback.includes(origin)) found.browser.loopback.push(origin);
  } else if (!found.browser.hosts.some(sameHost(host))) found.browser.hosts.push(host);
  found.browser.blocked = found.browser.blocked.filter((blocked) => !sameHost(host)(blocked));
  if (params.remember && !isLoopbackHost(host.host)) {
    const key = repoKey(found.repository);
    const kept = browsers(mock).remembered.get(key) ?? [];
    if (!kept.some(sameHost(host))) browsers(mock).remembered.set(key, [...kept, host]);
  }
  return view(found);
}

export const rememberedHosts = (mock: MockState, repository: RepoRef): BrowserHost[] =>
  structuredClone(browsers(mock).remembered.get(repoKey(repository)) ?? []);

export function forgetHost(mock: MockState, repository: RepoRef, host: BrowserHost): void {
  const key = repoKey(repository);
  browsers(mock).remembered.set(
    key,
    (browsers(mock).remembered.get(key) ?? []).filter((kept) => !sameHost(host)(kept)),
  );
}

function summaryOf(capture: ReviewCapture): ReviewCaptureSummary {
  const { console: entries, network } = capture;
  return {
    id: capture.id,
    sessionId: capture.sessionId,
    stepId: capture.stepId,
    evidenceId: capture.evidenceId,
    sha: capture.sha,
    url: capture.url,
    createdAt: capture.createdAt,
    counts: {
      console: entries.length,
      errors: entries.filter((entry) => entry.level === 'error').length,
      requests: network.length,
      failed: network.filter((request) => request.failed !== null || (request.status ?? 0) >= 400).length,
    },
  };
}

export function captureStep(
  mock: MockState,
  params: { browserId: string; stepId: string },
  ctx: Pick<MockContext, 'origin'>,
): { evidence: ReviewEvidence; capture: ReviewCaptureSummary } {
  const found = owned(mock, params.browserId, ctx.origin);
  const s = liveSession(mock, found.browser.sessionId);
  const kept = [...mockReview(mock).captures.values()].filter((capture) => capture.sessionId === s.id);
  if (kept.length >= CAPTURE_LIMITS.perSession)
    throw suiteError('INVALID_INPUT', `A session keeps at most ${CAPTURE_LIMITS.perSession} captures`, {
      data: { reason: 'tooMany' },
    });
  const evidence = addEvidence(mock, { sessionId: s.id, stepId: params.stepId, data: TINY_PNG });
  const at = mock.iso();
  const origin = found.browser.url.replace(/^(https?:\/\/[^/]+).*$/, '$1');
  const capture: ReviewCapture = {
    id: mock.id(),
    sessionId: s.id,
    stepId: params.stepId,
    evidenceId: evidence.id,
    sha: s.testedSha,
    url: found.browser.url,
    console: [
      { level: 'log', text: 'Refunds page ready', source: { url: `${origin}/build/app.js`, line: 12 }, at },
      {
        level: 'error',
        text: "Uncaught TypeError: Cannot read properties of null (reading 'total')",
        source: { url: `${origin}/build/app.js`, line: 88 },
        at,
      },
    ],
    network: [
      {
        method: 'GET',
        url: `${origin}/orders?page=…`,
        type: 'document',
        status: 200,
        mime: 'text/html',
        bytes: 18_204,
        ms: 41,
        failed: null,
        blocked: false,
        requestId: 'r_0192f3a47b2c7d4e8f901a2b3c4da1b2',
      },
      {
        method: 'POST',
        url: `${origin}/refunds`,
        type: 'fetch',
        status: 500,
        mime: 'application/json',
        bytes: 312,
        ms: 120,
        failed: null,
        blocked: false,
        requestId: 'r_0192f3a47b2c7d4e8f901a2b3c4da1b3',
      },
      {
        method: 'GET',
        url: 'https://www.googletagmanager.com/gtm.js?id=…',
        type: 'script',
        status: null,
        mime: null,
        bytes: null,
        ms: null,
        failed: 'net::ERR_BLOCKED_BY_CLIENT',
        blocked: true,
        requestId: null,
      },
    ],
    dropped: { console: 0, network: 0 },
    createdAt: at,
  };
  mockReview(mock).captures.set(capture.id, capture);
  // On a branch site, the site's own records of the window's requests: what a finding then keeps (WP 14.14b).
  if (s.target.kind === 'site' && s.target.siteId !== null)
    recordReviewVisit(
      mock,
      s.target.siteId,
      capture.network.flatMap((request) =>
        request.requestId === null
          ? []
          : [{ requestId: request.requestId, method: request.method, path: new URL(request.url).pathname }],
      ),
    );
  mock.events.broadcast('review.sessions.changed', { sessionId: s.id, reason: 'updated' });
  return { evidence, capture: summaryOf(capture) };
}

export function overlay(
  mock: MockState,
  params: { browserId: string; image: string } | { browserId: string; off: true },
  ctx: Pick<MockContext, 'origin'>,
): void {
  const found = owned(mock, params.browserId, ctx.origin);
  // The mock-up is checked as a screenshot is (plan §3.2.2), shown, and never kept.
  if ('image' in params) checkImage(params.image);
  found.browser.overlay = 'image' in params;
}

export function closeBrowser(
  mock: MockState,
  browserId: string,
  ctx: Pick<MockContext, 'origin' | 'emit'>,
): void {
  owned(mock, browserId, ctx.origin);
  browsers(mock).open.delete(browserId);
  ctx.emit('review.browser.changed', { browserId, reason: 'closed' });
}

export const listBrowsers = (mock: MockState, origin: OriginPort): ReviewBrowser[] =>
  [...browsers(mock).open.values()].filter((found) => found.origin === origin).map(view);

export function listCaptures(mock: MockState, sessionId: string): ReviewCaptureSummary[] {
  session(mock, sessionId);
  return [...mockReview(mock).captures.values()]
    .filter((capture) => capture.sessionId === sessionId)
    .map(summaryOf);
}

export function getCapture(mock: MockState, captureId: string): ReviewCapture {
  const found = mockReview(mock).captures.get(captureId);
  if (!found) throw suiteError('NOT_FOUND', `Capture ${captureId} not found`);
  return structuredClone(found);
}

export function removeCapture(mock: MockState, captureId: string): void {
  const { sessionId } = getCapture(mock, captureId);
  mockReview(mock).captures.delete(captureId);
  mock.events.broadcast('review.sessions.changed', { sessionId, reason: 'updated' });
}

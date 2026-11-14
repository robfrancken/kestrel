import {
  BROWSER_HOSTS_MAX,
  BROWSERS_MAX,
  CAPTURE_LIMITS,
  repoSlug,
  suiteError,
  type BrowserHost,
  type CompareSide,
  type Persona,
  type RepoRef,
  type ReviewBrowser,
  type ReviewCapture,
  type ReviewCaptureSummary,
  type ReviewEvidence,
  type ReviewSession,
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
// Only the window that opened a review window drives it, one window per session, persona and layout, BROWSERS_MAX in
// all and BROWSER_HOSTS_MAX hosts each; plain http never leaves this machine. Nothing here posts anything. Plan §3.6:
// a site target lists three personas, and no login command runs (the window opens on the site as it is); side by side,
// the base site's view sits beside the branch's, and a capture takes both.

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

/** The users a site target's recipe lists in the mock. */
export const MOCK_PERSONAS: Persona[] = [
  { id: 'admin', label: 'Admin', detail: 'Every permission' },
  { id: 'support', label: 'Support', detail: 'Orders and refunds, no settings' },
  { id: 'customer', label: 'Customer' },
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

export function listPersonas(mock: MockState, sessionId: string): Persona[] {
  return liveSession(mock, sessionId).target.kind === 'site' ? structuredClone(MOCK_PERSONAS) : [];
}

export function openBrowser(
  mock: MockState,
  params: { sessionId: string; persona?: string; baseSiteId?: string },
  ctx: Pick<MockContext, 'origin'>,
): ReviewBrowser {
  const s = liveSession(mock, params.sessionId);
  const siteUrl = (branch: string) => `http://${branch}.${s.repository.name}.localhost:8180/`;
  const url =
    s.target.kind === 'url' ? s.target.url : s.target.kind === 'site' ? siteUrl(s.target.branch) : null;
  if (url === null)
    throw suiteError('INVALID_INPUT', 'Choose where to test first: a site or a URL', {
      data: { reason: 'noTarget' },
    });
  refuseHttpOffMachine(url);
  const persona =
    params.persona === undefined ? undefined : MOCK_PERSONAS.find((known) => known.id === params.persona);
  if (params.persona !== undefined && (s.target.kind !== 'site' || persona === undefined))
    throw suiteError('INVALID_INPUT', "The site under test doesn't list this persona", {
      data: { reason: 'noPersona' },
    });
  if (params.baseSiteId !== undefined && s.target.kind !== 'site')
    throw suiteError('INVALID_INPUT', 'Run the base branch as a site first', { data: { reason: 'noBase' } });
  const baseUrl =
    s.target.kind === 'site' && params.baseSiteId !== undefined ? siteUrl(`${s.target.branch}-base`) : null;
  // One window per session, persona and layout: opening it again answers the one that is open.
  const open = [...browsers(mock).open.values()];
  const existing = open.find(
    (found) =>
      found.browser.sessionId === s.id &&
      found.browser.persona?.id === persona?.id &&
      (found.browser.base !== undefined) === (baseUrl !== null) &&
      found.origin === ctx.origin,
  );
  if (existing) return view(existing);
  if (open.length >= BROWSERS_MAX) throw tooMany(`${BROWSERS_MAX} review windows open at once`);
  const target = hostOf(url);
  const base = baseUrl === null ? null : hostOf(baseUrl);
  const remembered = browsers(mock).remembered.get(repoKey(s.repository)) ?? [];
  const browser: ReviewBrowser = {
    id: mock.id(),
    sessionId: s.id,
    url: elided(url),
    loopback: [target, ...(base === null ? [] : [base])]
      .filter((origin) => isLoopbackHost(origin.host))
      .map((origin) => `${origin.host}:${origin.port}`),
    hosts: isLoopbackHost(target.host) ? [...remembered] : [target, ...remembered],
    blocked: TRIED.filter((tried) => !remembered.some(sameHost(tried))).map((tried, n) => ({
      ...tried,
      count: 3 - n,
    })),
    overlay: false,
    ...(persona && { persona: { id: persona.id, label: persona.label } }),
    ...(baseUrl !== null &&
      params.baseSiteId !== undefined && {
        base: { siteId: params.baseSiteId, url: elided(baseUrl) },
      }),
  };
  browsers(mock).open.set(browser.id, { browser, origin: ctx.origin, repository: s.repository });
  return structuredClone(browser);
}

/** The other view of a side-by-side window goes to the path and query `from`'s view is at, on its own origin. */
export function syncBrowser(
  mock: MockState,
  params: { browserId: string; from: CompareSide },
  ctx: Pick<MockContext, 'origin' | 'emit'>,
): void {
  const found = owned(mock, params.browserId, ctx.origin);
  const base = found.browser.base;
  if (base === undefined) throw suiteError('INVALID_INPUT', 'This review window shows one site');
  const [from, to] = params.from === 'base' ? [base.url, found.browser.url] : [found.browser.url, base.url];
  const source = new URL(from);
  const synced = elided(`${new URL(to).origin}${source.pathname}${source.search}`);
  if (params.from === 'base') found.browser.url = synced;
  else base.url = synced;
  ctx.emit('review.browser.changed', {
    browserId: found.browser.id,
    reason: 'navigated',
    url: synced,
    side: params.from === 'base' ? 'branch' : 'base',
  });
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
    ...(found.browser.base && { side: 'branch' as const }),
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
    ...(capture.side && { side: capture.side }),
    counts: {
      console: entries.length,
      errors: entries.filter((entry) => entry.level === 'error').length,
      requests: network.length,
      failed: network.filter((request) => request.failed !== null || (request.status ?? 0) >= 400).length,
    },
  };
}

interface Taken {
  evidence: ReviewEvidence;
  capture: ReviewCaptureSummary;
}

export function captureStep(
  mock: MockState,
  params: { browserId: string; stepId: string },
  ctx: Pick<MockContext, 'origin'>,
): Taken & { base?: Taken } {
  const found = owned(mock, params.browserId, ctx.origin);
  const s = liveSession(mock, found.browser.sessionId);
  const kept = [...mockReview(mock).captures.values()].filter((capture) => capture.sessionId === s.id);
  const base = found.browser.base;
  if (kept.length + (base ? 2 : 1) > CAPTURE_LIMITS.perSession)
    throw suiteError('INVALID_INPUT', `A session keeps at most ${CAPTURE_LIMITS.perSession} captures`, {
      data: { reason: 'tooMany' },
    });
  if (!base) return takeCapture(mock, s, params.stepId, found.browser.url);
  return {
    ...takeCapture(mock, s, params.stepId, found.browser.url, 'branch'),
    base: takeCapture(mock, s, params.stepId, base.url, 'base'),
  };
}

function takeCapture(
  mock: MockState,
  s: ReviewSession,
  stepId: string,
  url: string,
  side?: CompareSide,
): Taken {
  const evidence = addEvidence(mock, { sessionId: s.id, stepId, data: TINY_PNG });
  const at = mock.iso();
  const origin = url.replace(/^(https?:\/\/[^/]+).*$/, '$1');
  const capture: ReviewCapture = {
    id: mock.id(),
    sessionId: s.id,
    stepId,
    evidenceId: evidence.id,
    sha: s.testedSha,
    url,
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
    ...(side && { side }),
  };
  mockReview(mock).captures.set(capture.id, capture);
  // On a branch site, the site's own records of the window's requests: what a finding then keeps (WP 14.14b). The
  // base view's requests went to the base site, which keeps its own.
  if (s.target.kind === 'site' && s.target.siteId !== null && side !== 'base')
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

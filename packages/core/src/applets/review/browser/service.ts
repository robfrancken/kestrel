import { randomBytes } from 'node:crypto';
import { isIPv6 } from 'node:net';

import {
  BROWSER_BLOCKED_MAX,
  BROWSER_HOSTS_MAX,
  BROWSER_LOOPBACK_MAX,
  BROWSERS_MAX,
  BrowserChangeSchema,
  CAPTURE_LIMITS,
  type CORE_METHODS,
  EVIDENCE_PER_SESSION_MAX,
  MainCaptureSchema,
  repoSlug,
  suiteError,
  toSuiteError,
  type BrowserHost,
  type CompareSide,
  type EgressSource,
  type ParsedParamsOf,
  type Persona,
  type RepoRef,
  type ReviewBrowser,
  type ReviewCaptureSummary,
  type ReviewEvidence,
  type ReviewTarget,
} from '@suite/contracts';
import type { EgressGate } from '@suite/egress';
import type { z } from 'zod';

import type { PersonaLoginQuery } from '#core/runtimes';
import type { MainClient, OriginPort } from '#core/services';
import {
  captureSummary,
  type AppStore,
  type ReviewCaptureRow,
  type ReviewSessionRow,
} from '#core/store/types';
import { elideUrl, redactCapture } from '../capture/redact';
import { sameRepository } from '../deps';
import { checkStorage, decodeImage, type Evidence } from '../evidence/store';
import { evidenceRefusal, sniff } from '../evidence/sniff';
import type { TestedAs } from '../tested-as';
import { canonicalHost, hostOf, isLoopbackHost, neverAllowed, sameHost } from './hosts';

// Review Phase 3 plan §3.1 (PR 8, WP 14.15, REVIEW-18): the review window's core side. Main shows the site; the core
// owns the state: which session a window serves, the app window that opened it (only that one drives it, NOT_FOUND
// otherwise, as sign-ins do), its lists, its proxy credentials and what its page was refused. Every connection the
// window makes goes through the proxy (review Phase 3 PR 7's), which reaches loopback only at the window's own origins
// and any other host only by the gate rules registered here, over https. A capture's screenshot becomes the step's
// evidence through review.evidence.add's checks, and its console and network are redacted and capped (capture/
// redact.ts). The overlay's image is sniffed as evidence is and never stored.
//
// §3.6 (WP 14.16): a window can sign in as one of the target site's personas (one window per session and persona,
// each with its own partition in main), and show the base branch's site beside the branch's. The persona's one-time
// login URL comes from `sites` through the shared registry and goes to main only: it is never returned, emitted,
// logged or stored, and what main reports back is elided as any URL is. A side-by-side capture takes both views.

/** The proxy's side the core drives, as review Phase 3 PR 7's `startBrowseProxy` gives it. */
export interface ReviewProxy {
  readonly port: number;
  open(window: { id: string; username: string; password: string; loopback: readonly string[] }): void;
  update(windowId: string, loopback: readonly string[]): void;
  close(windowId: string): void;
  stop(): Promise<void>;
}

type WindowCalls = MainClient['main']['reviewWindow'];
type BrowserChange = z.infer<typeof BrowserChangeSchema>;

export interface BrowserDeps {
  store: Pick<
    AppStore,
    'reviewBrowseHosts' | 'reviewCaptures' | 'reviewEvidence' | 'reviewFindings' | 'sites'
  >;
  /** A live session's row: NOT_FOUND for an unknown one, refused once it was started over. */
  session(sessionId: string): ReviewSessionRow;
  evidence: Pick<Evidence, 'add'>;
  main: Pick<WindowCalls, 'open' | 'navigate' | 'allow' | 'capture' | 'overlay' | 'close' | 'sync'>;
  /** Starts the proxy with the first window; it tells `blocked` what it refused a window's page. */
  startProxy(blocked: (windowId: string, target: BrowserHost) => void): Promise<ReviewProxy>;
  /** A site's URL while it serves, as `sites` gives it (runtimes/site-targets.ts); null otherwise. */
  siteUrl(siteId: string): Promise<string | null>;
  /** §3.6: a site's personas, and a persona's one-time login URL, as `sites` gives them; null for an unknown site. */
  personas(siteId: string): Promise<Persona[] | null>;
  login(query: PersonaLoginQuery): Promise<string | null>;
  /** §3.6: which personas the session's windows signed in as, for its sign-off. */
  testedAs: Pick<TestedAs, 'add'>;
  gate: Pick<EgressGate, 'allowFor' | 'revokeOwner'>;
  /** review.browser.changed to the window that opened it. */
  emit(origin: OriginPort, change: BrowserChange): void;
  newId(): string;
  now(): Date;
}

/** A screenshot and its capture, for a step. */
export interface Taken {
  evidence: ReviewEvidence;
  capture: ReviewCaptureSummary;
}

export interface Browsers {
  open(
    params: { sessionId: string; persona?: string | undefined; baseSiteId?: string | undefined },
    origin: OriginPort,
    signal: AbortSignal,
  ): Promise<ReviewBrowser>;
  /** §3.6: the session's target site's personas; none for a URL target or a site not run yet. */
  personas(sessionId: string): Promise<Persona[]>;
  /** §3.6: a side-by-side window's other view goes where `from`'s is. */
  sync(params: { browserId: string; from: CompareSide }, origin: OriginPort): Promise<void>;
  navigate(params: Parameters<WindowCalls['navigate']>[0], origin: OriginPort): Promise<void>;
  allow(
    params: BrowserHost & { browserId: string; remember: boolean },
    origin: OriginPort,
  ): Promise<ReviewBrowser>;
  hosts(repository: RepoRef): BrowserHost[];
  forget(repository: RepoRef, host: BrowserHost): void;
  capture(
    params: { browserId: string; stepId: string },
    origin: OriginPort,
  ): Promise<Taken & { base?: Taken }>;
  overlay(
    params: ParsedParamsOf<typeof CORE_METHODS, 'review.browser.overlay'>,
    origin: OriginPort,
  ): Promise<void>;
  close(browserId: string, origin: OriginPort): Promise<void>;
  list(origin: OriginPort): ReviewBrowser[];
  /** Main's main.reviewWindow.changed. */
  changed(change: unknown): void;
  /** A session changed (Sessions.onChanged): its window closes once the session is started over or retargeted. */
  sessionChanged(sessionId: string): void;
  releaseOrigin(origin: OriginPort): Promise<void>;
  closeAll(): Promise<void>;
}

interface Window {
  id: string;
  sessionId: string;
  origin: OriginPort;
  repository: RepoRef;
  /** The session's target the window was opened for: it closes when the session's changes. */
  sessionTarget: ReviewTarget;
  /** The target's own host, which the repository's remembered hosts never take away. */
  target: BrowserHost;
  url: string;
  loopback: string[];
  hosts: BrowserHost[];
  blocked: (BrowserHost & { count: number })[];
  overlay: boolean;
  /** The proxy's refusals listed in the current second (`proxyBlocked`). */
  notices: { second: number; count: number };
  /** §3.6: the persona it signed in as. */
  persona: { id: string; label: string } | null;
  /** §3.6: side by side, the base site's view: where it is, and the commit its captures name. */
  base: { siteId: string; url: string; sha: string } | null;
}

/** The proxy's refusals listed per window per second, as main limits its own: a page can't flood the core. */
const PROXY_NOTICES_PER_SECOND = 10;

const owner = (id: string): EgressSource => ({ kind: 'reviewWindow', id });
/** The branch sites' Run locally runs a pull request as (review's pullBranch); its base, beside it (§3.6). */
const pullBranch = (number: number): string => `pr-${number}`;
const baseBranch = (number: number): string => `pr-${number}-base`;

const sameTarget = (a: ReviewTarget, b: ReviewTarget): boolean => {
  if (a.kind === 'url' && b.kind === 'url') return a.url === b.url;
  if (a.kind === 'site' && b.kind === 'site') return a.branch === b.branch && a.siteId === b.siteId;
  return a.kind === b.kind;
};
const refused = (
  reason: 'noTarget' | 'notCovered' | 'tooMany' | 'noPersona' | 'noBase',
  message: string,
  host?: string,
) => suiteError('INVALID_INPUT', message, { data: { reason, ...(host === undefined ? {} : { host }) } });

/** What any change from main carries: what is left when the rest fails its schema, so a `closed` is never dropped. */
const ChangeCoreSchema = BrowserChangeSchema.pick({ browserId: true, reason: true });

export function createBrowsers(deps: BrowserDeps): Browsers {
  const windows = new Map<string, Window>();
  // The proxy runs while a window is open: started with the first, stopped with the last.
  let proxy: ReviewProxy | null = null;
  let starting: Promise<ReviewProxy> | null = null;
  /** Each session's captures, one at a time, so two at once can't pass its caps (security review of #365). */
  const capturing = new Map<string, Promise<unknown>>();

  const view = (w: Window): ReviewBrowser => ({
    id: w.id,
    sessionId: w.sessionId,
    url: w.url,
    loopback: [...w.loopback],
    hosts: w.hosts.map((h) => ({ ...h })),
    blocked: w.blocked.map((b) => ({ ...b })),
    overlay: w.overlay,
    ...(w.persona === null ? {} : { persona: { ...w.persona } }),
    ...(w.base === null ? {} : { base: { siteId: w.base.siteId, url: w.base.url } }),
  });

  /** The window, when `origin` opened it; NOT_FOUND otherwise. */
  function owned(browserId: string, origin: OriginPort): Window {
    const w = windows.get(browserId);
    if (!w || w.origin.id !== origin.id)
      throw suiteError('NOT_FOUND', `Review window ${browserId} not found`);
    return w;
  }

  /** Whether the window may go to `to`: loopback only at its origins, any other host only over https, allowed. */
  function covers(w: Window, to: URL): boolean {
    const target = hostOf(to);
    if (neverAllowed(target.host)) return false;
    if (isLoopbackHost(target.host)) return w.loopback.includes(`${target.host}:${target.port}`);
    return to.protocol === 'https:' && w.hosts.some(sameHost(target));
  }

  /** The gate's rules for the window: https to each host it may reach (loopback is the proxy's to allow). */
  const allowRules = (w: Window) =>
    deps.gate.allowFor(
      owner(w.id),
      w.hosts.map((h) => ({ host: h.host, port: h.port, protocol: 'https' as const })),
      { applet: 'review', reason: 'browse' },
    );

  /** The running proxy, started if no window has it yet. */
  function running(): Promise<ReviewProxy> {
    starting ??= deps.startProxy(proxyBlocked).then(
      (started) => (proxy = started),
      (error: unknown) => {
        starting = null;
        throw error;
      },
    );
    return starting;
  }

  /** Forgets a window at once (its proxy entry and its rules); the proxy stops with the last window. */
  function drop(w: Window): Promise<void> {
    windows.delete(w.id);
    deps.gate.revokeOwner(owner(w.id));
    proxy?.close(w.id);
    if (windows.size > 0 || proxy === null) return Promise.resolve();
    const stopping = proxy;
    proxy = null;
    starting = null;
    return stopping.stop();
  }

  /**
   * A capture for the step, after the session's earlier ones (capture() queues it). `side` names a side-by-side
   * window's view; `room` is how many captures this one press takes, so a pair is never cut in half by the caps.
   */
  async function takeCapture(w: Window, stepId: string, side?: CompareSide, room = 1): Promise<Taken> {
    if (!windows.has(w.id)) throw suiteError('NOT_FOUND', `Review window ${w.id} not found`);
    const row = deps.session(w.sessionId);
    // Checked before main captures, as capturing clears its buffers.
    if (!row.steps.some((step) => step.id === stepId))
      throw suiteError('NOT_FOUND', `Step ${stepId} not found`);
    if (deps.store.reviewCaptures.summaries(row.id).length + room > CAPTURE_LIMITS.perSession)
      throw refused('tooMany', `At most ${CAPTURE_LIMITS.perSession} captures per session`);
    if (deps.store.reviewEvidence.list(row.id).length + room > EVIDENCE_PER_SESSION_MAX)
      throw evidenceRefusal('tooMany', `A session keeps at most ${EVIDENCE_PER_SESSION_MAX} screenshots`);
    // Main is trusted, but what it captured came from the page: read through the contract's bounded schema.
    const read = MainCaptureSchema.safeParse(
      await deps.main.capture({ browserId: w.id, ...(side === undefined ? {} : { side }) }),
    );
    if (!read.success) throw suiteError('IO_ERROR', 'The review window sent a capture that can’t be read');
    const kept = redactCapture(read.data);
    // Captures count toward the screenshots' 2 GiB; review.evidence.add checks it again for the screenshot.
    checkStorage(deps.store, kept.bytes);
    const evidence = await deps.evidence.add({ sessionId: row.id, stepId, data: read.data.png });
    const capture: ReviewCaptureRow = {
      id: deps.newId(),
      sessionId: row.id,
      stepId,
      evidenceId: evidence.id,
      // The base view shows the base branch's head, not the commit under test.
      sha: side === 'base' && w.base !== null ? w.base.sha : row.testedSha,
      url: kept.url,
      console: kept.console,
      network: kept.network,
      dropped: kept.dropped,
      counts: kept.counts,
      bytes: kept.bytes,
      createdAt: deps.now().toISOString(),
      ...(side === undefined ? {} : { side }),
    };
    deps.store.reviewCaptures.insert(capture);
    return { evidence, capture: captureSummary(capture) };
  }

  /**
   * Where the session tests: its URL, or its branch site's while it serves. A site target is the session's own branch
   * site only: its pull request's branch, in the session's Project (and its environment, when it names one). The
   * renderer chose both the branch and the site, so a site of another branch, Project or environment, a main site or
   * an unknown id is no target (security review of #585).
   */
  async function targetUrl(row: ReviewSessionRow): Promise<URL | null> {
    const { target } = row;
    if (target.kind === 'url') return URL.parse(target.url);
    if (target.kind !== 'site' || target.siteId === null || target.branch !== pullBranch(row.number))
      return null;
    return ownSite(row, target.siteId, target.branch) === null ? null : servedUrl(target.siteId);
  }

  /** The branch site `siteId` when it is `branch`'s run in the session's Project (and environment); null otherwise. */
  function ownSite(row: ReviewSessionRow, siteId: string, branch: string) {
    const site = deps.store.sites.get(siteId);
    if (
      site?.branch?.name !== branch ||
      row.projectId === null ||
      site.projectId !== row.projectId ||
      (row.environmentKey !== null && site.environmentKey !== row.environmentKey)
    )
      return null;
    return site;
  }

  const servedUrl = async (siteId: string): Promise<URL | null> => {
    const served = await deps.siteUrl(siteId);
    return served === null ? null : URL.parse(served);
  };

  /**
   * §3.6: the base site beside a site target: the session's `pr-<n>-base` run of its base branch, in the same Project
   * and environment, serving on this machine. The renderer names it, so anything else is refused `noBase`.
   */
  async function baseSite(row: ReviewSessionRow, siteId: string): Promise<{ url: URL; sha: string }> {
    const site = row.target.kind === 'site' ? ownSite(row, siteId, baseBranch(row.number)) : null;
    const url = site === null ? null : await servedUrl(siteId);
    if (!site?.branch || url === null || !isLoopbackHost(hostOf(url).host))
      throw refused('noBase', 'Run the base branch as a site first');
    return { url, sha: site.branch.head.sha };
  }

  /**
   * §3.6: the persona's one-time login URL for `siteId`, on `url`'s origin. Only main ever sees it: it is neither
   * returned nor kept, and an error about it never holds it.
   */
  async function loginUrl(
    siteId: string,
    persona: string,
    url: URL,
    origin: OriginPort,
    signal: AbortSignal,
  ) {
    const login = await deps.login({ siteId, personaId: persona, origin, signal });
    if (login === null) throw refused('noPersona', 'The site under test doesn’t list this persona');
    if (URL.parse(login)?.origin !== url.origin)
      throw suiteError('TOOL_FAILED', 'The login URL isn’t on the site’s own address', {
        data: { reason: 'personaLogin', failure: 'otherOrigin' },
      });
    return login;
  }

  /** Main's main.reviewWindow.changed, or a refusal of the proxy's (proxyBlocked). */
  function changed(raw: unknown): void {
    const change: BrowserChange | undefined =
      BrowserChangeSchema.safeParse(raw).data ?? ChangeCoreSchema.safeParse(raw).data;
    const w = change === undefined ? undefined : windows.get(change.browserId);
    if (change === undefined || !w) return;
    // What reaches a renderer has its query values elided.
    const url = change.url === undefined ? undefined : elideUrl(change.url);
    if (change.reason === 'navigated' && url !== undefined) {
      if (change.side === 'base' && w.base !== null) w.base.url = url;
      else w.url = url;
    }
    if (change.reason === 'blocked' && change.host !== undefined && change.port !== undefined) {
      const tried = { host: change.host, port: change.port };
      const seen = w.blocked.find(sameHost(tried));
      w.blocked = [
        { ...tried, count: (seen?.count ?? 0) + 1 },
        ...w.blocked.filter((b) => !sameHost(tried)(b)),
      ].slice(0, BROWSER_BLOCKED_MAX);
    }
    if (change.reason === 'closed') void drop(w).catch(() => undefined);
    deps.emit(w.origin, { ...change, ...(url === undefined ? {} : { url }) });
  }

  /** What the proxy refused a window's page, listed as main's notices are, at most ten a second per window. */
  function proxyBlocked(windowId: string, target: BrowserHost): void {
    const w = windows.get(windowId);
    if (!w) return;
    const second = Math.floor(deps.now().getTime() / 1_000);
    if (w.notices.second !== second) w.notices = { second, count: 0 };
    if (++w.notices.count > PROXY_NOTICES_PER_SECOND) return;
    // The proxy gives an IPv6 address bare; the window lists it as a URL writes it, in brackets.
    const host = isIPv6(target.host) ? `[${target.host}]` : target.host;
    changed({ browserId: windowId, reason: 'blocked', host, port: target.port });
  }

  /** Closes a window the core stopped serving, and tells the app window that opened it. */
  async function retire(w: Window): Promise<void> {
    const dropped = drop(w);
    await deps.main.close({ browserId: w.id }).catch(() => undefined);
    await dropped;
    deps.emit(w.origin, { browserId: w.id, reason: 'closed' });
  }

  return {
    async open({ sessionId, persona, baseSiteId }, origin, signal) {
      const row = deps.session(sessionId);
      // One window per session, persona and layout (§3.1.1, §3.6): opening it again answers the one that is open, from
      // the app window that opened it; another app window can't take it over.
      const opened = (): ReviewBrowser | null => {
        const found = [...windows.values()].find(
          (w) =>
            w.sessionId === row.id &&
            (w.persona?.id ?? null) === (persona ?? null) &&
            (w.base !== null) === (baseSiteId !== undefined),
        );
        if (found && found.origin.id !== origin.id)
          throw refused('tooMany', 'This session’s review window is open in another window');
        return found ? view(found) : null;
      };
      const open = opened();
      if (open) return open;
      const url = await targetUrl(row);
      if (url === null)
        throw refused(
          'noTarget',
          row.target.kind === 'site' ? 'Run the branch site first' : 'Choose a URL to test first',
        );
      const target = hostOf(url);
      // The target gets a gate rule too, so it is judged as any host the tester allows (security review of #365).
      if (neverAllowed(target.host))
        throw refused('notCovered', `${target.host} is never reachable from a review window`, target.host);
      const loopback = isLoopbackHost(target.host);
      if (url.protocol === 'http:' && !loopback)
        throw refused(
          'notCovered',
          `Plain http never leaves this machine: ${target.host} needs https`,
          target.host,
        );
      // §3.6: a persona is one of the target site's, and signs in through its login command (which may ask the
      // recipe's approval first); side by side, the base site serves too and signs in as the same persona.
      const siteId = row.target.kind === 'site' ? row.target.siteId : null;
      let signedIn: { id: string; label: string } | null = null;
      if (persona !== undefined) {
        const listed = siteId === null ? null : await deps.personas(siteId);
        const found = listed?.find((candidate) => candidate.id === persona);
        if (found === undefined) throw refused('noPersona', 'The site under test doesn’t list this persona');
        signedIn = { id: found.id, label: found.label };
      }
      const base =
        baseSiteId === undefined ? null : { siteId: baseSiteId, ...(await baseSite(row, baseSiteId)) };
      const urls = {
        branch:
          persona === undefined || siteId === null
            ? url.href
            : await loginUrl(siteId, persona, url, origin, signal),
        base:
          base === null
            ? null
            : persona === undefined
              ? base.url.href
              : await loginUrl(base.siteId, persona, base.url, origin, signal),
      };
      const baseHost = base === null ? null : hostOf(base.url);
      let started = await running();
      // The last window closed while this one waited: its proxy is stopping, so start another.
      while (started !== proxy) started = await running();
      // Checked once the proxy runs, so two opens at once still make one window.
      const raced = opened();
      if (raced) return raced;
      if (windows.size >= BROWSERS_MAX)
        throw refused('tooMany', `At most ${BROWSERS_MAX} review windows are open`);

      const remembered = deps.store.reviewBrowseHosts.list(row.repository);
      const hosts = [...(loopback ? [] : [target]), ...remembered]
        .filter((h, i, all) => all.findIndex(sameHost(h)) === i)
        .slice(0, BROWSER_HOSTS_MAX);
      const w: Window = {
        id: deps.newId(),
        sessionId: row.id,
        origin,
        repository: row.repository,
        sessionTarget: row.target,
        target,
        url: elideUrl(url.href),
        loopback: [...(loopback ? [target] : []), ...(baseHost === null ? [] : [baseHost])]
          .map((h) => `${h.host}:${h.port}`)
          .filter((h, i, all) => all.indexOf(h) === i),
        hosts,
        blocked: [],
        overlay: false,
        notices: { second: 0, count: 0 },
        persona: signedIn,
        base: base === null ? null : { siteId: base.siteId, url: elideUrl(base.url.href), sha: base.sha },
      };
      // 32 random bytes for the password, compared in constant time by the proxy; never logged or sent to a renderer.
      const credentials = {
        username: `w${randomBytes(12).toString('hex')}`,
        password: randomBytes(32).toString('base64url'),
      };
      windows.set(w.id, w);
      started.open({ id: w.id, ...credentials, loopback: w.loopback });
      allowRules(w);
      try {
        await deps.main.open({
          browserId: w.id,
          ownerWindowId: origin.windowId,
          title: [
            `${repoSlug(row.repository)} #${row.number}`,
            ...(signedIn === null ? [] : [signedIn.label]),
            ...(base === null ? [] : ['base and branch']),
          ]
            .join(' · ')
            .slice(0, 200),
          // §3.6: a persona's login URL, which main loads and never reports or logs.
          url: urls.branch,
          ...(urls.base === null ? {} : { base: { url: urls.base } }),
          proxy: { port: started.port, ...credentials },
          loopback: w.loopback,
          hosts: w.hosts,
        });
      } catch (error) {
        await drop(w);
        // Main's own words stay in main's log: they may name what it was given.
        throw suiteError('IO_ERROR', 'The review window couldn’t open', {
          data: { code: toSuiteError(error).code },
        });
      }
      if (signedIn !== null) deps.testedAs.add(row.id, signedIn.label);
      return view(w);
    },

    async personas(sessionId) {
      const { target } = deps.session(sessionId);
      if (target.kind !== 'site' || target.siteId === null) return [];
      return (await deps.personas(target.siteId)) ?? [];
    },

    async sync({ browserId, from }, origin) {
      const w = owned(browserId, origin);
      if (w.base === null) throw suiteError('INVALID_INPUT', 'This review window shows one site');
      await deps.main.sync({ browserId, from });
    },

    async navigate({ browserId, to }, origin) {
      const w = owned(browserId, origin);
      if (typeof to === 'object') {
        const url = URL.parse(to.url);
        if (url === null || !covers(w, url)) {
          const host = url === null ? '' : hostOf(url).host;
          throw refused('notCovered', `Allow ${host} for this window first`, host);
        }
      }
      await deps.main.navigate({ browserId, to });
    },

    async allow({ browserId, host, port, remember }, origin) {
      const w = owned(browserId, origin);
      const name = canonicalHost(host);
      if (name === null || neverAllowed(name))
        throw refused('notCovered', `${host} is never reachable from a review window`, host);
      const entry = { host: name, port };
      if (isLoopbackHost(name)) {
        const loopbackOrigin = `${name}:${port}`;
        if (!w.loopback.includes(loopbackOrigin)) {
          if (w.loopback.length >= BROWSER_LOOPBACK_MAX)
            throw refused('tooMany', `At most ${BROWSER_LOOPBACK_MAX} local addresses per review window`);
          w.loopback.push(loopbackOrigin);
          proxy?.update(w.id, w.loopback);
        }
      } else {
        const remembered = remember ? deps.store.reviewBrowseHosts.list(w.repository) : [];
        const tooMany = (hosts: readonly BrowserHost[]) =>
          !hosts.some(sameHost(entry)) && hosts.length >= BROWSER_HOSTS_MAX;
        if (tooMany(w.hosts))
          throw refused('tooMany', `At most ${BROWSER_HOSTS_MAX} hosts per review window`);
        if (tooMany(remembered))
          throw refused('tooMany', `At most ${BROWSER_HOSTS_MAX} hosts are remembered per repository`);
        if (!w.hosts.some(sameHost(entry))) {
          w.hosts.push(entry);
          allowRules(w);
        }
        if (remember) deps.store.reviewBrowseHosts.add(w.repository, entry, deps.now().toISOString());
      }
      w.blocked = w.blocked.filter((b) => !sameHost(entry)(b));
      await deps.main.allow({ browserId, loopback: w.loopback, hosts: w.hosts });
      return view(w);
    },

    hosts: (repository) => deps.store.reviewBrowseHosts.list(repository),

    forget(repository, host) {
      deps.store.reviewBrowseHosts.remove(repository, host);
      // Open windows of the repository lose it too, but never their own target.
      for (const w of windows.values()) {
        if (
          !sameRepository(w.repository, repository) ||
          sameHost(w.target)(host) ||
          !w.hosts.some(sameHost(host))
        )
          continue;
        w.hosts = w.hosts.filter((h) => !sameHost(host)(h));
        allowRules(w);
        void deps.main
          .allow({ browserId: w.id, loopback: w.loopback, hosts: w.hosts })
          .catch(() => undefined);
      }
    },

    capture({ browserId, stepId }, origin) {
      const w = owned(browserId, origin);
      // §3.6: side by side, both views, the branch's first; each names its side.
      const take = async (): Promise<Taken & { base?: Taken }> =>
        w.base === null
          ? takeCapture(w, stepId)
          : {
              ...(await takeCapture(w, stepId, 'branch', 2)),
              base: await takeCapture(w, stepId, 'base'),
            };
      const run = (capturing.get(w.sessionId) ?? Promise.resolve()).then(take, take);
      const settled = run.catch(() => undefined);
      capturing.set(w.sessionId, settled);
      void settled.then(() => {
        if (capturing.get(w.sessionId) === settled) capturing.delete(w.sessionId);
      });
      return run;
    },

    async overlay(params, origin) {
      const w = owned(params.browserId, origin);
      if ('off' in params) {
        await deps.main.overlay({ browserId: w.id, off: true });
        w.overlay = false;
        return;
      }
      // Decoded, sniffed and walked as evidence is (PNG, JPEG and WebP; never SVG); shown, never stored.
      const { mime } = sniff(decodeImage(params.image));
      await deps.main.overlay({ ...params, mime });
      w.overlay = true;
    },

    async close(browserId, origin) {
      const w = owned(browserId, origin);
      await deps.main.close({ browserId }).catch(() => undefined);
      await drop(w);
    },

    list: (origin) => [...windows.values()].filter((w) => w.origin.id === origin.id).map(view),

    changed,

    sessionChanged(sessionId) {
      for (const w of [...windows.values()].filter((found) => found.sessionId === sessionId)) {
        let row: ReviewSessionRow | null;
        try {
          row = deps.session(sessionId);
        } catch {
          // Started over or removed.
          row = null;
        }
        if (row === null || !sameTarget(row.target, w.sessionTarget)) void retire(w).catch(() => undefined);
      }
    },

    async releaseOrigin(origin) {
      for (const w of [...windows.values()].filter((found) => found.origin.id === origin.id)) {
        await deps.main.close({ browserId: w.id }).catch(() => undefined);
        await drop(w);
      }
    },

    async closeAll() {
      for (const w of [...windows.values()]) await drop(w);
    },
  };
}

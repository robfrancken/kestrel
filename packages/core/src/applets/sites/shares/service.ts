import { randomBytes } from 'node:crypto';

import {
  ENDED_SHARE_PROBLEMS,
  suiteError,
  TUNNEL_KINDS,
  type ApprovalRequest,
  type EgressPurpose,
  type ShareProblem,
  type ShareStartParamsSchema,
  type ShareToolsSchema,
  type SiteShare,
} from '@suite/contracts';
import type { EgressGate, ShareEvent, ShareRoute } from '@suite/egress';
import type { OriginPort } from '@suite/rpc';
import type { z } from 'zod';

import type { AppStore, SiteRecord } from '#core/store/types';
import { sameProcess, type ProcessIdentity } from '#core/jobs/identity';
import type { ApprovalPrompt } from '#core/runtime/protection';
import { approvalContext } from '../records';
import type { TunnelTokens } from './tokens';
import { TUNNELS, tunnelEnv, type TunnelKind } from './tools';

// Sharing one running site (sites Phase 3 plan §3.4, Q12–Q14). A share needs a running web process, its tool and the
// tool's token, then the deploy rung at confirm or stricter, even on local. It listens through the router's worker
// (127.0.0.1 for a tunnel's end, the picked private address for LAN) with a share key by default and an expiry always.
// A tunnel's tool runs as argv with its token only in its environment, behind one-off egress rules for its hosts. The
// share never outlives its expiry (checked by the wall clock), its site, its tool, its LAN address, the router's
// worker or the core: every end closes the listener, kills the tool's group, revokes the rules and deletes the row.
// It never resumes: at the next start a recorded tool still running is killed, if it is still itself. The key leaves
// only through start and link; tool output goes only to share.log. Nothing here logs a key or a token.

export type ShareStartParams = z.infer<typeof ShareStartParamsSchema>;
export type ShareTools = z.infer<typeof ShareToolsSchema>;

/** One tunnel tool to run: its argv and its own variables (the token), added to the clean environment. */
export interface TunnelLaunch {
  siteId: string;
  file: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  /** Variables of the user's own left out of the clean environment. */
  dropEnv: RegExp | null;
}

export interface LaunchedTunnel {
  pid: number;
  startedAt: string;
  program: string;
  exited: Promise<number | null>;
}

/** Runs a tool in its own group, its output to share.log, each line also to `onLine` (read for the URL, kept nowhere). */
export type TunnelLauncher = (
  launch: TunnelLaunch,
  onLine: (line: string) => void,
) => Promise<LaunchedTunnel>;

export interface SharesRouter {
  setShares(routes: readonly ShareRoute[]): void;
  onShare(listener: (event: ShareEvent) => void): void;
  /** The router's worker is gone (a crash, a replacement): every share listener went with it. */
  onWorkerLost(listener: () => void): void;
}

export interface SharesDeps {
  store: Pick<AppStore, 'sites' | 'siteShares' | 'projects'>;
  /** The site's web port on 127.0.0.1 while it serves, else null. */
  servedPort(siteId: string): number | null;
  router: SharesRouter;
  findTool(kind: TunnelKind): Promise<{ binary: string; version: string | null; managed: boolean } | null>;
  tokens: Pick<TunnelTokens, 'has' | 'read'> & Partial<Pick<TunnelTokens, 'set'>>;
  launch: TunnelLauncher;
  gate: Pick<EgressGate, 'allow' | 'noteUse'>;
  approve(
    request: ApprovalRequest,
    origin: OriginPort,
    signal?: AbortSignal,
    prompt?: ApprovalPrompt,
  ): Promise<unknown>;
  identity(pid: number): Promise<ProcessIdentity | null>;
  /** Kills a tool's process group. */
  kill(pid: number): void;
  /** This computer's private IPv4 addresses now. */
  addresses(): { name: string; address: string }[];
  /** sites.changed: the site's share changed. */
  changed(siteId: string): void;
  /** An OS notification. */
  notify(record: SiteRecord, title: string, body: string): void;
  /** Writes a tool's config file (user-only) under `name` and gives its path. */
  writeConfig(siteId: string, name: string, content: string): Promise<string>;
  removeConfig(file: string): Promise<void>;
  newId(): string;
}

export interface SharesService {
  tools(): Promise<ShareTools>;
  start(
    params: ShareStartParams,
    origin: OriginPort,
    signal?: AbortSignal,
  ): Promise<{ share: SiteShare; shareSecret: string | null }>;
  link(siteId: string): { url: string | null; shareSecret: string | null };
  stop(siteId: string): Promise<void>;
  setToken(kind: 'ngrok' | 'expose', token: string | null): Promise<void>;
  /** The site's share as the renderer sees it: live, or the last one that failed or ended. */
  shareOf(siteId: string): SiteShare | null;
  /** The site's served port may have changed: a share on another port (or none) ends. */
  siteChanged(siteId: string): void;
  /** At start: a recorded tool still running is killed if it is still itself; every row goes. */
  cleanOrphans(): Promise<void>;
  close(): Promise<void>;
}

/** How long a tool may take to print its public URL. */
const URL_TIMEOUT_MS = 30_000;
/** How long the router's worker may take to open a listener. */
const LISTEN_TIMEOUT_MS = 5_000;
/** How often the wall clock is checked against an expiry: timers stop while the computer sleeps, the clock doesn't. */
const EXPIRY_CHECK_MS = 10_000;
/** How often a LAN share's address is looked for. */
const ADDRESS_CHECK_MS = 30_000;
const MINUTE = 60_000;

const KIND_LABELS: Record<SiteShare['kind'], string> = {
  lan: 'the local network',
  cloudflare: 'a Cloudflare quick tunnel',
  ngrok: 'ngrok',
  expose: 'Expose',
};

interface Live {
  id: string;
  record: SiteRecord;
  share: SiteShare;
  secret: string | null;
  route: ShareRoute;
  pid: number | null;
  rules: { revoke(): void }[];
  config: string | null;
  timer: ReturnType<typeof setTimeout> | null;
}

const iso = (time: number): string => new Date(time).toISOString();

const notSharable = (record: SiteRecord) =>
  suiteError('INVALID_INPUT', `${record.name} has no running web process to share`, {
    data: { reason: 'notSharable' },
  });
const sharedAlready = (record: SiteRecord) =>
  suiteError('INVALID_INPUT', `${record.name} is shared already`, { data: { reason: 'shared' } });

export function sharesService(deps: SharesDeps): SharesService {
  const { store } = deps;
  /** The shares starting or on, by site. */
  const live = new Map<string, Live>();
  /** The last share that failed or ended, by site: it lingers with its reason until the next one starts. */
  const last = new Map<string, SiteShare>();
  /** Starts waiting for their listener, by share id. */
  const listening = new Map<string, (event: ShareEvent) => void>();
  let addressTimer: ReturnType<typeof setInterval> | null = null;

  const routes = (): ShareRoute[] => [...live.values()].map((entry) => entry.route);
  const byShareId = (id: string): Live | undefined => [...live.values()].find((entry) => entry.id === id);

  deps.router.onShare((event) => {
    const waiting = listening.get(event.id);
    if (waiting) {
      listening.delete(event.id);
      return waiting(event);
    }
    // A listener that closed by itself: its expiry in the worker, or a failure.
    const entry = byShareId(event.id);
    if (entry && 'error' in event)
      void end(entry.record.id, event.error === 'expired' ? 'expired' : 'toolFailed');
  });
  deps.router.onWorkerLost(() => {
    for (const siteId of [...live.keys()]) void end(siteId, 'toolFailed');
  });

  function watchAddresses(): void {
    const lan = [...live.values()].some((entry) => entry.share.kind === 'lan');
    if (lan && addressTimer === null)
      addressTimer = setInterval(() => {
        const here = new Set(deps.addresses().map((entry) => entry.address));
        for (const entry of [...live.values()])
          if (entry.share.address !== null && !here.has(entry.share.address))
            void end(entry.record.id, 'addressGone');
      }, ADDRESS_CHECK_MS);
    if (!lan && addressTimer !== null) {
      clearInterval(addressTimer);
      addressTimer = null;
    }
  }

  function watchExpiry(entry: Live): void {
    const check = () => {
      if (live.get(entry.record.id) !== entry) return;
      const left = entry.route.expiresAt - Date.now();
      if (left <= 0) return void end(entry.record.id, 'expired');
      entry.timer = setTimeout(check, Math.min(left, EXPIRY_CHECK_MS));
    };
    check();
  }

  /**
   * Ends the site's live share: listener, tool, rules, config and row. With a reason it lingers as ended (an
   * ENDED_SHARE_PROBLEMS reason) or failed; without one (Stop, the core closing) it is simply gone.
   */
  async function end(siteId: string, reason: ShareProblem | null): Promise<void> {
    const entry = live.get(siteId);
    if (!entry) return;
    live.delete(siteId);
    if (entry.timer !== null) clearTimeout(entry.timer);
    listening.get(entry.id)?.({ id: entry.id, error: 'ended' });
    listening.delete(entry.id);
    deps.router.setShares(routes());
    // Never pid 0: that would be the core's own process group.
    if (entry.pid !== null && entry.pid > 0) deps.kill(entry.pid);
    for (const rule of entry.rules) rule.revoke();
    store.siteShares.remove(entry.id);
    watchAddresses();
    if (reason !== null) {
      const ended = (ENDED_SHARE_PROBLEMS as readonly string[]).includes(reason);
      last.set(siteId, { ...entry.share, state: ended ? 'ended' : 'failed', url: null, problem: reason });
    }
    if (reason === 'expired')
      deps.notify(
        entry.record,
        `${entry.record.name} is no longer shared`,
        'Its share reached the time you gave it, and has stopped.',
      );
    deps.changed(siteId);
    if (entry.config !== null) await deps.removeConfig(entry.config).catch(() => undefined);
  }

  /** A share that can't begin (no tool, no token): failed with its problem, nothing asked or started. */
  function failed(record: SiteRecord, params: ShareStartParams, problem: ShareProblem): SiteShare {
    const now = Date.now();
    const share: SiteShare = {
      kind: params.kind,
      state: 'failed',
      url: null,
      address: params.kind === 'lan' ? params.address : null,
      startedAt: iso(now),
      expiresAt: iso(now + params.minutes * MINUTE),
      requireKey: params.requireKey,
      problem,
      recordingVisitors: false, // nothing records a share's visitors until capture's router side (WP 13.20b)
    };
    last.set(record.id, share);
    deps.changed(record.id);
    return share;
  }

  /** Opens the listener through the router's worker: its port, or why not. */
  function listen(entry: Live): Promise<ShareEvent> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        listening.delete(entry.id);
        resolve({ id: entry.id, error: 'timeout' });
      }, LISTEN_TIMEOUT_MS);
      listening.set(entry.id, (event) => {
        clearTimeout(timer);
        resolve(event);
      });
      deps.router.setShares(routes());
    });
  }

  const result = (siteId: string, secret: string | null) => {
    const entry = live.get(siteId);
    const share = entry?.share ?? last.get(siteId);
    if (share === undefined) throw suiteError('INTERNAL', 'The share vanished');
    return { share, shareSecret: entry !== undefined && entry.share.state === 'on' ? secret : null };
  };

  /** Runs the tunnel's tool to the listener and waits for its public URL. */
  async function tunnel(entry: Live, kind: TunnelKind, binary: string, port: number, token: string | null) {
    const spec = TUNNELS[kind];
    const purpose: EgressPurpose = {
      applet: 'sites',
      reason: 'tunnel',
      source: { kind: 'tunnel', id: entry.id },
    };
    for (const host of spec.hosts) {
      entry.rules.push(deps.gate.allow({ ...host, purpose, expiresAt: iso(entry.route.expiresAt) }));
      deps.gate.noteUse(host, purpose);
    }
    const config =
      spec.config === null
        ? null
        : await deps.writeConfig(entry.record.id, `${kind}-${entry.id}`, spec.config);
    // Stopped, or expired, while the config was written: nothing launches, and the file goes.
    if (live.get(entry.record.id) !== entry) {
      if (config !== null) await deps.removeConfig(config).catch(() => undefined);
      return;
    }
    entry.config = config;
    let found: (url: string) => void = () => undefined;
    const url = new Promise<string>((resolve) => (found = resolve));
    let launched: LaunchedTunnel;
    try {
      launched = await deps.launch(
        {
          siteId: entry.record.id,
          file: binary,
          args: spec.argv(port, entry.config),
          env: tunnelEnv({}, spec, token),
          dropEnv: spec.dropEnv,
        },
        (line) => {
          const named = spec.urlIn(line);
          if (named !== null) found(named);
        },
      );
    } catch {
      return end(entry.record.id, 'toolFailed');
    }
    entry.pid = launched.pid;
    store.siteShares.put({
      id: entry.id,
      siteId: entry.record.id,
      kind,
      pid: launched.pid,
      startedAt: launched.startedAt,
      program: launched.program,
      expiresAt: iso(entry.route.expiresAt),
    });
    // If the share already ended while the tool started, its process goes now.
    if (live.get(entry.record.id) !== entry) return deps.kill(launched.pid);
    void launched.exited.then(() => {
      if (live.get(entry.record.id) === entry) void end(entry.record.id, 'toolFailed');
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const outcome = await Promise.race([
      url,
      new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), URL_TIMEOUT_MS))),
      launched.exited.then(() => null),
    ]);
    clearTimeout(timer);
    if (live.get(entry.record.id) !== entry) return;
    if (outcome === null) return end(entry.record.id, 'urlNotFound');
    entry.share = { ...entry.share, state: 'on', url: outcome };
    deps.changed(entry.record.id);
  }

  return {
    async tools() {
      const tools = await Promise.all(
        TUNNEL_KINDS.map(async (kind) => {
          const tool = await deps.findTool(kind);
          const tokenNeeded = TUNNELS[kind].tokenEnv !== null;
          return {
            kind,
            binary: tool?.binary ?? null,
            version: tool?.version ?? null,
            managed: tool?.managed ?? false,
            hasToken: tokenNeeded && deps.tokens.has(kind),
            tokenNeeded,
          };
        }),
      );
      return { tools, addresses: deps.addresses() };
    },

    async start(params, origin, signal) {
      const record = store.sites.get(params.siteId);
      if (!record) throw suiteError('NOT_FOUND', `Site ${params.siteId} not found`);
      if (deps.servedPort(record.id) === null) throw notSharable(record);
      if (live.has(record.id)) throw sharedAlready(record);
      if (params.kind === 'lan' && !deps.addresses().some((entry) => entry.address === params.address))
        throw suiteError('INVALID_INPUT', 'Pick one of this computer’s private addresses', {
          data: { reason: 'addressNotHere' },
        });
      const kind = params.kind === 'lan' ? null : params.kind;
      const tool = kind === null ? null : await deps.findTool(kind);
      if (kind !== null) {
        if (tool === null) return { share: failed(record, params, 'toolNotFound'), shareSecret: null };
        if (TUNNELS[kind].tokenEnv !== null && !deps.tokens.has(kind))
          return { share: failed(record, params, 'tokenMissing'), shareSecret: null };
      }

      const where = params.kind === 'lan' ? ` on ${params.address}` : '';
      const key = params.requireKey
        ? 'with a share key'
        : 'without a share key: anyone with the link can open it';
      await deps.approve(
        {
          applet: 'sites',
          riskClass: 'deploy',
          target: record.name,
          context: approvalContext(record),
          summary: `Share ${record.name} through ${KIND_LABELS[params.kind]}${where} for ${params.minutes} minutes, ${key}.`,
          // Local's deploy rung is allow: a share still asks (Q14).
          atLeast: 'confirm',
        },
        origin,
        signal,
        // It asks about sharing, not deploying (hunt 7 S4).
        { action: `Share ${record.name}` },
      );
      // What runs is what was approved: the site's port now, and no second share.
      const target = deps.servedPort(record.id);
      if (target === null) throw notSharable(record);
      if (live.has(record.id)) throw sharedAlready(record);
      const token = kind !== null && TUNNELS[kind].tokenEnv !== null ? await deps.tokens.read(kind) : null;

      const id = deps.newId();
      const now = Date.now();
      const expiresAt = now + params.minutes * MINUTE;
      const secret = params.requireKey ? randomBytes(16).toString('hex') : null;
      const entry: Live = {
        id,
        record,
        secret,
        route: {
          id,
          bind: params.kind === 'lan' ? params.address : '127.0.0.1',
          target,
          shareSecret: secret,
          proto: params.kind === 'lan' ? 'http' : 'https',
          expiresAt,
        },
        share: {
          kind: params.kind,
          state: 'starting',
          url: null,
          address: params.kind === 'lan' ? params.address : null,
          startedAt: iso(now),
          expiresAt: iso(expiresAt),
          requireKey: params.requireKey,
          problem: null,
          recordingVisitors: false, // nothing records a share's visitors until capture's router side (WP 13.20b)
        },
        pid: null,
        rules: [],
        config: null,
        timer: null,
      };
      live.set(record.id, entry);
      last.delete(record.id);
      store.siteShares.put({
        id,
        siteId: record.id,
        kind: params.kind,
        pid: null,
        startedAt: null,
        program: null,
        expiresAt: iso(expiresAt),
      });
      watchExpiry(entry);
      watchAddresses();
      deps.changed(record.id);

      const opened = await listen(entry);
      if (live.get(record.id) !== entry) return result(record.id, null);
      if ('error' in opened) {
        await end(record.id, opened.error === 'EADDRNOTAVAIL' ? 'addressGone' : 'toolFailed');
        return result(record.id, null);
      }
      if (params.kind === 'lan') {
        entry.share = { ...entry.share, state: 'on', url: `http://${params.address}:${opened.port}/` };
        deps.changed(record.id);
        return result(record.id, secret);
      }
      await tunnel(entry, params.kind, tool?.binary ?? '', opened.port, token);
      return result(record.id, secret);
    },

    link(siteId) {
      const entry = live.get(siteId);
      return entry?.share.state === 'on'
        ? { url: entry.share.url, shareSecret: entry.secret }
        : { url: null, shareSecret: null };
    },

    async stop(siteId) {
      if (live.has(siteId)) return end(siteId, null);
      if (last.delete(siteId)) deps.changed(siteId);
    },

    async setToken(kind, token) {
      if (!deps.tokens.set) throw suiteError('INTERNAL', 'Tokens can’t be set here');
      await deps.tokens.set(kind, token);
    },

    shareOf: (siteId) => live.get(siteId)?.share ?? last.get(siteId) ?? null,

    siteChanged(siteId) {
      const entry = live.get(siteId);
      if (entry && deps.servedPort(siteId) !== entry.route.target) void end(siteId, 'siteStopped');
    },

    async cleanOrphans() {
      for (const row of store.siteShares.list()) {
        if (row.pid !== null && row.pid > 0 && row.startedAt !== null && row.program !== null) {
          const running = await deps.identity(row.pid);
          if (sameProcess({ program: row.program, startedAt: row.startedAt }, running)) deps.kill(row.pid);
        }
        store.siteShares.remove(row.id);
      }
    },

    async close() {
      await Promise.all([...live.keys()].map((siteId) => end(siteId, null)));
      if (addressTimer !== null) clearInterval(addressTimer);
      addressTimer = null;
    },
  };
}

import type { ApprovalRequest } from '@suite/contracts';
import type { AllowRule, ShareEvent, ShareRoute } from '@suite/egress';
import type { OriginPort } from '@suite/rpc';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  sharesService,
  type SharesDeps,
  type ShareStartParams,
  type TunnelLaunch,
} from '#core/applets/sites/shares/service';
import type { ApprovalPrompt } from '#core/runtime/protection';
import { createMemoryStore } from '#core/store/memory';
import type { SiteRecordDraft } from '#core/store/types';

// The shares core (sites Phase 3 plan §3.4, Review focus 4): a share needs a running site, a tool, its token and the
// deploy rung (confirm at least, Q14). A tunnel's tool runs as argv with its token only in its environment, behind
// one-off egress rules for its hosts. Every way a share ends (its expiry by the wall clock, the site stopping, the
// tool exiting, the address going, the router restarting, the core closing) closes the listener, kills the tool's
// group, revokes the rules and deletes the row; and at the next start an orphan is killed only if it is still itself.

const ORIGIN = { windowId: 1 } as unknown as OriginPort;
const MINUTE = 60_000;
const START = new Date('2026-10-27T10:00:00.000Z');
const LAN = { name: 'en0', address: '192.168.1.20' };

const draft = (name: string): SiteRecordDraft => ({
  name,
  slug: name,
  rootPath: `/projects/${name}`,
  projectId: null,
  environmentKey: null,
  phpSetting: 'auto',
  processes: {},
  branch: null,
});

interface Launched {
  file: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  dropEnv: RegExp | null;
  pid: number;
  exit(code: number | null): void;
}

function world(
  options: { lines?: string[]; tools?: Partial<Record<string, string | null>>; token?: string } = {},
) {
  const store = createMemoryStore();
  const site = store.sites.insert(draft('shop'));
  const served = { port: 8000 as number | null };
  const routes: ShareRoute[][] = [];
  const shareListeners: ((event: ShareEvent) => void)[] = [];
  const restartListeners: (() => void)[] = [];
  const shareRefusals = new Map<string, string>();
  let listenerPort = 41000;
  const approvals: ApprovalRequest[] = [];
  const prompts: (ApprovalPrompt | undefined)[] = [];
  const launched: Launched[] = [];
  const allowed: AllowRule[] = [];
  const used: string[] = [];
  let revoked = 0;
  const killed: number[] = [];
  const notified: string[] = [];
  const changed: string[] = [];
  const configs: { path: string; content: string }[] = [];
  const removedConfigs: string[] = [];
  const addresses = { list: [LAN] };
  /** Holds writeConfig until released, to stop a share while it runs. */
  const configGate: { wait: Promise<void> } = { wait: Promise.resolve() };
  let ids = 0;
  let pids = 5000;
  const tools: Record<string, string | null> = {
    cloudflare: '/usr/local/bin/cloudflared',
    ngrok: '/opt/homebrew/bin/ngrok',
    expose: null,
    ...options.tools,
  };

  const deps: SharesDeps = {
    store,
    servedPort: () => served.port,
    router: {
      setShares(next) {
        const known = new Set(routes.at(-1)?.map((route) => route.id) ?? []);
        routes.push([...next]);
        for (const route of next)
          if (!known.has(route.id))
            queueMicrotask(() => {
              const error = shareRefusals.get(route.id);
              const event: ShareEvent = error
                ? { id: route.id, error }
                : { id: route.id, port: ++listenerPort };
              for (const listener of shareListeners) listener(event);
            });
      },
      onShare: (listener) => void shareListeners.push(listener),
      onWorkerLost: (listener) => void restartListeners.push(listener),
    },
    findTool: (kind) =>
      Promise.resolve(tools[kind] ? { binary: tools[kind], version: '1.0.0', managed: false } : null),
    tokens: {
      has: (kind) => kind === 'ngrok' && options.token !== undefined,
      read: (kind) => Promise.resolve(kind === 'ngrok' ? (options.token ?? null) : null),
    },
    launch: (spec: TunnelLaunch, onLine) => {
      let exit: (code: number | null) => void = () => undefined;
      const exited = new Promise<number | null>((resolve) => (exit = resolve));
      const entry: Launched = { ...spec, args: [...spec.args], pid: ++pids, exit };
      launched.push(entry);
      setTimeout(() => {
        for (const line of options.lines ?? []) onLine(line);
      }, 10);
      return Promise.resolve({
        pid: entry.pid,
        startedAt: new Date().toISOString(),
        program: spec.file,
        exited,
      });
    },
    gate: {
      allow(rule) {
        allowed.push(rule);
        return {
          revoke() {
            revoked += 1;
          },
        };
      },
      noteUse: (target) => void used.push(`${target.host}:${target.port}`),
    },
    approve(request, _origin, _signal, prompt) {
      approvals.push(request);
      prompts.push(prompt);
      return Promise.resolve();
    },
    identity: () => Promise.resolve(null),
    kill: (pid) => void killed.push(pid),
    addresses: () => addresses.list,
    changed: (siteId) => void changed.push(siteId),
    notify: (_record, title) => void notified.push(title),
    async writeConfig(siteId, name, content) {
      const file = `/data/sites/${siteId}/${name}.yml`;
      configs.push({ path: file, content });
      await configGate.wait;
      return file;
    },
    removeConfig: (file) => {
      removedConfigs.push(file);
      return Promise.resolve();
    },
    newId: () => `share-${++ids}`,
  };
  const shares = sharesService(deps);
  return {
    store,
    site,
    served,
    routes,
    approvals,
    prompts,
    launched,
    allowed,
    used,
    killed,
    notified,
    changed,
    configs,
    removedConfigs,
    addresses,
    shareRefusals,
    configGate,
    deps,
    shares,
    get revoked() {
      return revoked;
    },
    restartRouter: () => restartListeners.forEach((listener) => listener()),
  };
}

const CLOUDFLARE_URL = '2026-10-27T10:00:01Z INF |  https://quiet-river-4821.trycloudflare.com  |';
const tunnel = (siteId: string, kind: 'cloudflare' | 'ngrok' = 'cloudflare'): ShareStartParams => ({
  siteId,
  kind,
  minutes: 60,
  requireKey: true,
  recordVisitors: false,
});
const lan = (siteId: string): ShareStartParams => ({
  siteId,
  kind: 'lan',
  address: LAN.address,
  minutes: 15,
  requireKey: true,
  recordVisitors: false,
});

/** Starts a share while letting the fake clock run the tool's output. */
async function started<T>(run: Promise<T>): Promise<T> {
  await vi.advanceTimersByTimeAsync(50);
  return run;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
});
afterEach(() => vi.useRealTimers());

describe('starting a share', () => {
  it('refuses a site with no running web process, asking nothing', async () => {
    const { shares, site, served, approvals } = world();
    served.port = null;

    await expect(shares.start(tunnel(site.id), ORIGIN)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notSharable' },
    });
    expect(approvals).toEqual([]);
  });

  it('fails a share whose tool or token is missing, asking nothing', async () => {
    const missing = world({ tools: { cloudflare: null } });
    expect(await missing.shares.start(tunnel(missing.site.id), ORIGIN)).toMatchObject({
      share: { state: 'failed', problem: 'toolNotFound' },
      shareSecret: null,
    });
    const noToken = world();
    expect(await noToken.shares.start(tunnel(noToken.site.id, 'ngrok'), ORIGIN)).toMatchObject({
      share: { state: 'failed', problem: 'tokenMissing' },
    });
    expect([...missing.approvals, ...noToken.approvals]).toEqual([]);
  });

  it('asks the deploy rung, confirm at least, naming the site, the kind, the expiry and the key', async () => {
    const { shares, site, approvals, prompts } = world({ lines: [CLOUDFLARE_URL] });

    await started(shares.start(tunnel(site.id), ORIGIN));

    expect(approvals).toEqual([
      expect.objectContaining({ applet: 'sites', riskClass: 'deploy', target: 'shop', atLeast: 'confirm' }),
    ]);
    expect(approvals[0]?.summary).toMatch(/shop.*Cloudflare.*60 minutes.*key/i);
    // Hunt 7 S4: the prompt asks about sharing, never "Confirm: Deploy".
    expect(prompts).toEqual([{ action: 'Share shop' }]);
  });

  it('LAN: listens on the picked address, and only start and link give the key', async () => {
    const { shares, site, routes, store, launched } = world();

    const { share, shareSecret } = await started(shares.start(lan(site.id), ORIGIN));

    expect(shareSecret).toMatch(/^[0-9a-f]{32}$/);
    expect(routes.at(-1)).toEqual([
      {
        id: 'share-1',
        bind: LAN.address,
        target: 8000,
        shareSecret,
        proto: 'http',
        expiresAt: START.getTime() + 15 * MINUTE,
      },
    ]);
    expect(share).toMatchObject({
      kind: 'lan',
      state: 'on',
      url: 'http://192.168.1.20:41001/',
      address: LAN.address,
    });
    expect(shares.link(site.id)).toEqual({ url: 'http://192.168.1.20:41001/', shareSecret });
    expect(JSON.stringify(shares.shareOf(site.id))).not.toContain(shareSecret);
    expect(store.siteShares.list()).toEqual([
      expect.objectContaining({ id: 'share-1', siteId: site.id, kind: 'lan', pid: null }),
    ]);
    expect(launched).toEqual([]);
  });

  it('refuses a LAN address this computer doesn’t have', async () => {
    const { shares, site } = world();

    const elsewhere: ShareStartParams = {
      siteId: site.id,
      kind: 'lan',
      address: '10.9.9.9',
      minutes: 15,
      requireKey: true,
      recordVisitors: false,
    };
    await expect(shares.start(elsewhere, ORIGIN)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('cloudflare: runs cloudflared to the listener, reads its URL, and allows its hosts for this share only', async () => {
    const { shares, site, launched, allowed, used, store } = world({
      lines: ['INF starting', CLOUDFLARE_URL],
    });

    const { share } = await started(shares.start(tunnel(site.id), ORIGIN));

    expect(launched[0]?.file).toBe('/usr/local/bin/cloudflared');
    expect(launched[0]?.args).toEqual(expect.arrayContaining(['--no-autoupdate', '--protocol', 'http2']));
    expect(launched[0]?.args.at(-1)).toBe('http://127.0.0.1:41001');
    expect(share).toMatchObject({
      state: 'on',
      url: 'https://quiet-river-4821.trycloudflare.com/',
      address: null,
    });
    expect(allowed.map((rule) => `${rule.host}:${rule.port}`)).toEqual([
      'api.trycloudflare.com:443',
      'region1.v2.argotunnel.com:7844',
      'region2.v2.argotunnel.com:7844',
    ]);
    expect(allowed[0]).toMatchObject({
      purpose: { applet: 'sites', reason: 'tunnel', source: { kind: 'tunnel', id: 'share-1' } },
      expiresAt: new Date(START.getTime() + 60 * MINUTE).toISOString(),
    });
    expect(used).toHaveLength(3);
    expect(store.siteShares.list()[0]).toMatchObject({
      pid: launched[0]?.pid,
      program: '/usr/local/bin/cloudflared',
    });
  });

  it('fails with urlNotFound when the tool names no public URL within 30 s, and cleans up', async () => {
    const { shares, site, killed, launched, routes, store } = world({ lines: ['https://evil.example/'] });

    const run = shares.start(tunnel(site.id), ORIGIN);
    await vi.advanceTimersByTimeAsync(30_100);

    expect(await run).toMatchObject({ share: { state: 'failed', problem: 'urlNotFound' } });
    expect(killed).toEqual([launched[0]?.pid]);
    expect(routes.at(-1)).toEqual([]);
    expect(store.siteShares.list()).toEqual([]);
  });

  it('cloudflare: gives cloudflared an empty config of its own and none of the user’s TUNNEL_* variables', async () => {
    const { shares, site, launched, configs } = world({ lines: [CLOUDFLARE_URL] });

    await started(shares.start(tunnel(site.id), ORIGIN));

    expect(configs).toEqual([{ path: `/data/sites/${site.id}/cloudflare-share-1.yml`, content: '' }]);
    expect(launched[0]?.args.slice(0, 3)).toEqual(['tunnel', '--config', configs[0]?.path]);
    expect(launched[0]?.dropEnv?.test('TUNNEL_ORIGIN_CERT')).toBe(true);
  });

  it('never launches a tool when the share was stopped while its config was written', async () => {
    const line = JSON.stringify({ msg: 'started tunnel', url: 'https://5d3a.ngrok-free.app' });
    const made = world({ lines: [line], token: 'tok-2Xy9' });
    let release: () => void = () => undefined;
    made.configGate.wait = new Promise((resolve) => (release = resolve));

    // Handled at once: the start rejects while the timers advance (the share is gone), before an await could catch it.
    const run = made.shares.start(tunnel(made.site.id, 'ngrok'), ORIGIN).catch(() => undefined);
    await vi.advanceTimersByTimeAsync(10);
    await made.shares.stop(made.site.id);
    release();
    await vi.advanceTimersByTimeAsync(50);
    await run;

    expect(made.launched).toEqual([]);
    expect(made.removedConfigs).toEqual([made.configs[0]?.path]);
    expect(made.store.siteShares.list()).toEqual([]);
  });

  it('ngrok: the token goes only in NGROK_AUTHTOKEN, with a config that turns the local inspector off', async () => {
    const line = JSON.stringify({ msg: 'started tunnel', url: 'https://5d3a.ngrok-free.app' });
    const { shares, site, launched, configs } = world({ lines: [line], token: 'tok-2Xy9' });

    await started(shares.start(tunnel(site.id, 'ngrok'), ORIGIN));

    expect(launched[0]?.env['NGROK_AUTHTOKEN']).toBe('tok-2Xy9');
    expect(launched[0]?.args.join(' ')).not.toContain('tok-2Xy9');
    expect(configs[0]?.content).toMatch(/web_addr: false/);
    expect(configs[0]?.content).not.toContain('tok-2Xy9');
    expect(launched[0]?.args).toEqual(expect.arrayContaining(['--config', configs[0]?.path]));
  });
});

describe('every way a share ends', () => {
  async function sharedTunnel() {
    const made = world({ lines: [CLOUDFLARE_URL] });
    await started(made.shares.start(tunnel(made.site.id), ORIGIN));
    return made;
  }

  function expectCleanedUp(made: Awaited<ReturnType<typeof sharedTunnel>>, killed: boolean) {
    expect(made.routes.at(-1)).toEqual([]);
    expect(made.killed).toEqual(killed ? [made.launched[0]?.pid] : []);
    expect(made.revoked).toBe(made.allowed.length);
    expect(made.store.siteShares.list()).toEqual([]);
  }

  it('at its expiry by the wall clock, even when the laptop slept through every timer', async () => {
    const made = await sharedTunnel();
    // Asleep: the clock moves past the expiry and no timer has fired.
    vi.setSystemTime(START.getTime() + 61 * MINUTE);
    await vi.advanceTimersByTimeAsync(10_000);

    expect(made.shares.shareOf(made.site.id)).toMatchObject({
      state: 'ended',
      problem: 'expired',
      url: null,
    });
    expect(made.notified).toHaveLength(1);
    expectCleanedUp(made, true);
  });

  it('when the site stops, or starts again on another port', async () => {
    for (const port of [null, 8001]) {
      const made = await sharedTunnel();
      made.served.port = port;

      made.shares.siteChanged(made.site.id);
      await vi.advanceTimersByTimeAsync(0);

      expect(made.shares.shareOf(made.site.id)).toMatchObject({ state: 'ended', problem: 'siteStopped' });
      expectCleanedUp(made, true);
    }
  });

  it('when the tool exits', async () => {
    const made = await sharedTunnel();

    made.launched[0]?.exit(1);
    await vi.advanceTimersByTimeAsync(0);

    expect(made.shares.shareOf(made.site.id)).toMatchObject({ state: 'failed', problem: 'toolFailed' });
    expectCleanedUp(made, true);
  });

  it('when the LAN address goes away (another network)', async () => {
    const made = world();
    await started(made.shares.start(lan(made.site.id), ORIGIN));
    made.addresses.list = [];

    await vi.advanceTimersByTimeAsync(30_000);

    expect(made.shares.shareOf(made.site.id)).toMatchObject({ state: 'ended', problem: 'addressGone' });
    expect(made.routes.at(-1)).toEqual([]);
    expect(made.store.siteShares.list()).toEqual([]);
  });

  it('when the router’s worker restarts, taking the listener with it', async () => {
    const made = await sharedTunnel();

    made.restartRouter();
    await vi.advanceTimersByTimeAsync(0);

    expect(made.shares.shareOf(made.site.id)).toMatchObject({ state: 'failed', problem: 'toolFailed' });
    expectCleanedUp(made, true);
  });

  it('when the user stops it, leaving no share', async () => {
    const made = await sharedTunnel();

    await made.shares.stop(made.site.id);

    expect(made.shares.shareOf(made.site.id)).toBeNull();
    expect(made.shares.link(made.site.id)).toEqual({ url: null, shareSecret: null });
    expectCleanedUp(made, true);
  });

  it('when the core closes', async () => {
    const made = await sharedTunnel();

    await made.shares.close();

    expectCleanedUp(made, true);
  });
});

describe('cleanOrphans', () => {
  it('at start, kills a tunnel that is still the one recorded and drops every row', async () => {
    const made = world();
    const startedAt = '2026-10-27T09:00:00.000Z';
    made.store.siteShares.put({
      id: 'old-1',
      siteId: made.site.id,
      kind: 'cloudflare',
      pid: 4001,
      startedAt,
      program: '/usr/local/bin/cloudflared',
      expiresAt: '2026-10-27T10:00:00.000Z',
    });
    made.store.siteShares.put({
      id: 'old-2',
      siteId: made.site.id,
      kind: 'ngrok',
      pid: 4002,
      startedAt,
      program: '/opt/homebrew/bin/ngrok',
      expiresAt: '2026-10-27T10:00:00.000Z',
    });
    made.deps.identity = (pid) =>
      Promise.resolve(
        pid === 4001
          ? { program: '/usr/local/bin/cloudflared', startedAt: new Date(startedAt) }
          : { program: '/usr/bin/vim', startedAt: new Date(startedAt) },
      );

    await sharesService(made.deps).cleanOrphans();

    expect(made.killed).toEqual([4001]);
    expect(made.store.siteShares.list()).toEqual([]);
  });
});

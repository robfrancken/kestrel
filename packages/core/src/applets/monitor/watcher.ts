import {
  MONITOR_SWITCHABLE_RULES,
  MONITOR_WATCHER_SITES_MAX,
  MONITOR_WATCHER_SOURCES_MAX,
  MONITOR_WATCHER_UNITS_MAX,
  MonitorUnitSchema,
  MonitorWatcherSourceSchema,
  suiteError,
  type MonitorChangePlan,
  type MonitorChannel,
  type MonitorRefusal,
  type MonitorRules,
  type MonitorWatcher,
  type MonitorWatcherConfig,
  type MonitorWebhookFormat,
  type MonitorWatcherChangeRequest,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import type { PlannedServerChange, ServerChangeProvider } from '#core/servers/changes';
import { MONITOR_CHANNEL_KEYS } from '#core/servers/monitor-watch';
import type { AppStore, StoredSecret } from '#core/store/types';
import { watcherDrift } from './remote/watcher';
import { parseSiteTargets } from './sites';
import type { MonitorRemote, WatcherRead } from './seams';
import type { MonitorInternals } from './service';

// The monitor watcher and its channels (monitor applet design §4.10, MON-35–MON-37; WP 16.20): monitor.watcher.* and
// monitor.channels.*. The watcher is {applet.deploy}'s `monitorWatcher` change set, reached through the core's
// server-changes seam (servers/changes.ts), planned with the app's own rules, the units and file sources it watches,
// and the channels asked for, so the watcher on the Server judges as the app does.
//
// Where a channel goes is write-only: setWebhook and setEmail encrypt the address into the Server's secrets and answer
// nothing; get shows whether each is set, and the webhook's host alone. The address reaches nothing but the change
// set's channels file, which the engine writes over stdin; no result, event, log or error holds it.

export interface WatcherDeps {
  internals: Pick<MonitorInternals, 'runtime' | 'prefs' | 'setPrefs' | 'read'>;
  store: Pick<AppStore, 'serverSecrets' | 'settings'>;
  remote: () => Pick<MonitorRemote, 'watcher'>;
  changes: () => ServerChangeProvider;
  encrypt(plaintext: string): Promise<StoredSecret>;
  decrypt(stored: StoredSecret): Promise<string>;
  now: () => number;
}

/** The change sets the engine keeps at most: a watcher plan older than that is gone there too. */
const PLANS_KEPT = 100;

const refuse = (reason: MonitorRefusal, message: string, hint: string): never => {
  throw suiteError('INVALID_INPUT', message, { data: { reason }, hint });
};

/** The host a URL names, never its path or query; null when it can't be read. */
function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname || null;
  } catch {
    return null;
  }
}

/** The change set as monitor.*.plan answers it. */
const planOf = ({ changeSet: set, detail }: PlannedServerChange): MonitorChangePlan => ({
  planId: set.changeSetId,
  serverId: set.serverId,
  hash: set.hash,
  operations: set.operations,
  warnings: set.warnings,
  rung: set.rung,
  context: set.context,
  serverReaches: set.serverReaches,
  detail,
  createdAt: set.createdAt,
  expiresAt: set.expiresAt,
});

export function createWatcher(deps: WatcherDeps) {
  const { internals: m, store } = deps;
  /** The watcher plans this core made, by id (as many as the engine keeps): monitor.watcher.apply applies no other. */
  const planned = new Set<string>();

  const secret = (serverId: string, channel: MonitorChannel) =>
    store.serverSecrets.get(serverId, MONITOR_CHANNEL_KEYS[channel]);

  /** The Server's watcher as it is now, read over the watched Server's session. */
  const readWatcher = (serverId: string, origin: OriginPort, signal?: AbortSignal): Promise<WatcherRead> =>
    m.read(
      serverId,
      origin,
      (session) => deps.remote().watcher(session, Math.floor(deps.now() / 1000), signal),
      signal,
    );

  /** The app's rules as this Server has them, its watched units and the file sources the login reads. */
  function configOf(serverId: string, channels: MonitorWatcherConfig['channels']): MonitorWatcherConfig {
    const settings = store.settings.get();
    const prefs = m.prefs(serverId);
    const rules = structuredClone(settings['monitor.rules']);
    for (const id of MONITOR_SWITCHABLE_RULES) rules[id].enabled = prefs.rules[id] ?? rules[id].enabled;
    const rt = m.runtime(serverId);
    const disabled = new Set(prefs.disabledSources);
    const units = [
      ...new Set([
        ...rt.store
          .services()
          .filter((service) => service.kind === 'systemd' && service.watched)
          .map((service) => service.id),
        ...prefs.pinnedUnits,
      ]),
    ].filter((unit) => MonitorUnitSchema.safeParse(unit).success);
    const sources = rt.store
      .sources()
      .filter(
        (source) => source.origin === 'file' && source.available && !source.root && !disabled.has(source.id),
      )
      .map((source) => ({ id: source.id, path: source.locator, kind: source.kind }))
      .filter((source) => MonitorWatcherSourceSchema.safeParse(source).success);
    // The site checks (server observability, WP 16.22), as discovery and the linked Projects set them.
    const sites = parseSiteTargets(rt.store.fact('siteTargets')?.value)
      .slice(0, MONITOR_WATCHER_SITES_MAX)
      .map(({ name, path, tls, port, expect }) => ({ name, path, tls, port, expect }));
    return {
      rules: rules satisfies MonitorRules,
      units: units.slice(0, MONITOR_WATCHER_UNITS_MAX),
      sources: sources.slice(0, MONITOR_WATCHER_SOURCES_MAX),
      ...(sites.length > 0 ? { sites } : {}),
      channels,
      perHour: settings['monitor.notifications.perServerPerHour'],
    };
  }

  async function plan(
    serverId: string,
    request: MonitorWatcherChangeRequest,
    origin: OriginPort,
    signal?: AbortSignal,
  ): Promise<MonitorChangePlan> {
    const change = await deps.changes().plan(serverId, request, origin, signal);
    planned.add(change.changeSet.changeSetId);
    for (const id of [...planned].slice(0, -PLANS_KEPT)) planned.delete(id);
    return planOf(change);
  }

  return {
    async get(serverId: string, origin: OriginPort, signal?: AbortSignal): Promise<MonitorWatcher> {
      m.runtime(serverId);
      const read = await readWatcher(serverId, origin, signal);
      const webhook = secret(serverId, 'webhook');
      const format: MonitorWebhookFormat | null = m.prefs(serverId).webhookFormat ?? null;
      return {
        ...watcherDrift(read.files),
        config: read.config,
        lastRunAt: read.lastRunAt === null ? null : new Date(read.lastRunAt).toISOString(),
        channels: {
          webhook: {
            set: webhook !== null,
            host: webhook === null ? null : await deps.decrypt(webhook).then(hostOf, () => null),
            format: webhook === null ? null : format,
          },
          email: { set: secret(serverId, 'email') !== null },
        },
        sendmail: read.sendmail,
        access: read.user,
      };
    },

    async plan(
      serverId: string,
      channels: { webhook: boolean; email: boolean },
      origin: OriginPort,
      signal?: AbortSignal,
    ): Promise<MonitorChangePlan> {
      m.runtime(serverId);
      const format = m.prefs(serverId).webhookFormat;
      if (
        (channels.webhook && (secret(serverId, 'webhook') === null || format === undefined)) ||
        (channels.email && secret(serverId, 'email') === null)
      )
        refuse(
          'channelMissing',
          'A channel is on with nowhere to send yet',
          'Set where it goes, then plan again.',
        );
      const read = await readWatcher(serverId, origin, signal);
      if (!read.user)
        refuse(
          'watcherNeedsAccess',
          'The watcher runs as the monitor login, which this server doesn’t have',
          'Turn on the monitor login in its provisioning profile, then plan again.',
        );
      if (channels.email && !read.sendmail)
        refuse(
          'sendmailMissing',
          'This server has no /usr/sbin/sendmail to send e-mail with',
          'Install a mail transfer agent that provides sendmail, or use a webhook.',
        );
      // The watcher runs with NoNewPrivileges: Postfix's and Exim's sendmail can't deliver under it.
      if (channels.email && read.sendmailPrivileged)
        refuse(
          'sendmailMissing',
          'This server’s sendmail needs privileges the watcher doesn’t run with',
          'Use a webhook, or install msmtp-mta.',
        );
      const action = watcherDrift(read.files).installed ? 'apply' : 'install';
      const config = configOf(serverId, {
        webhook: channels.webhook ? (format ?? null) : null,
        email: channels.email,
      });
      return plan(serverId, { area: 'monitorWatcher', action, config }, origin, signal);
    },

    remove(serverId: string, origin: OriginPort, signal?: AbortSignal): Promise<MonitorChangePlan> {
      m.runtime(serverId);
      return plan(serverId, { area: 'monitorWatcher', action: 'remove' }, origin, signal);
    },

    async apply(
      planId: string,
      hash: string,
      origin: OriginPort,
      signal?: AbortSignal,
    ): Promise<{ jobId: string }> {
      if (!planned.has(planId))
        throw suiteError('PREVIEW_REQUIRED', 'Review the changes first', {
          hint: 'Plan the watcher again, then apply it.',
          data: { riskClass: 'provision', target: 'the monitor watcher', reason: 'missing' },
        });
      return deps.changes().apply(planId, hash, origin, signal);
    },

    async setWebhook(serverId: string, format: MonitorWebhookFormat, url: string): Promise<void> {
      m.runtime(serverId);
      store.serverSecrets.set(serverId, MONITOR_CHANNEL_KEYS.webhook, await deps.encrypt(url));
      m.setPrefs(serverId, (prefs) => ({ ...prefs, webhookFormat: format }));
    },

    async setEmail(serverId: string, address: string): Promise<void> {
      m.runtime(serverId);
      store.serverSecrets.set(serverId, MONITOR_CHANNEL_KEYS.email, await deps.encrypt(address));
    },

    clear(serverId: string, channel: MonitorChannel): void {
      m.runtime(serverId);
      store.serverSecrets.set(serverId, MONITOR_CHANNEL_KEYS[channel], null);
      if (channel === 'webhook')
        m.setPrefs(serverId, (prefs) => {
          const kept = { ...prefs };
          delete kept.webhookFormat;
          return kept;
        });
    },
  };
}

export type MonitorWatcherApi = ReturnType<typeof createWatcher>;

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  DEPLOY_SERVER_REASONS,
  DeployRungInfoSchema,
  HeartbeatUrlSchema,
  MANAGED_FILE_AREAS,
  ManagedPathSchema,
  SERVER_AREAS,
  SERVER_CHANGE_ACTIONS,
  ServerChangeRequestSchema,
  ServerOperationSchema,
  withHeartbeatUrl,
} from '#contracts/index';
import * as operations from '#contracts/server-changes/operations';
import { RestartUnitsSchema, UpdatesSelectionSchema } from '#contracts/server-changes/maintenance';
import { withServerUrlSecret } from '#contracts/server-changes/secrets';
import { MonitorWatcherConfigSchema, type MonitorWatcherConfig } from '#contracts/server-changes/watcher';
import {
  defaultMonitorRules,
  MONITOR_EVENTS,
  MONITOR_METHODS,
  MONITOR_REFUSALS,
  MONITOR_SWITCHABLE_RULES,
  MonitorChangePlanSchema,
  MonitorRebootSchema,
  type MonitorChangePlan,
} from '../index';

// Monitor applet design §4.9, §4.10 and §4.13 (WP 16.17, 2.61.0): Phase 3's contract. Upkeep and the watcher are
// {applet.deploy}'s change-set areas, planned exactly and approved by hash; every value a script or a config file
// takes is checked to a pattern first; the channel addresses are write-only secrets that no result or event can
// carry; the change-set vocabulary moved to a shared module under its old names.

const config: MonitorWatcherConfig = {
  rules: defaultMonitorRules(),
  units: ['nginx.service', 'php8.3-fpm.service'],
  sources: [{ id: 'nginx:shop.error', path: '/var/log/nginx/shop.error.log', kind: 'nginxError' }],
  channels: { webhook: 'slack', email: false },
  perHour: 6,
};

const plan: MonitorChangePlan = {
  planId: 'p1',
  serverId: 's1',
  hash: 'a'.repeat(64),
  operations: [
    {
      kind: 'command',
      argv: ['apt-get', 'install', '--only-upgrade', '-y', 'openssl=3.0.13-0ubuntu3.5'],
      sudo: true,
      why: 'install',
    },
  ],
  warnings: ['packagesStay', 'rebootAfter'],
  rung: { rung: 'typed', source: 'default', team: null },
  context: { tag: 'production', name: 'web-1' },
  serverReaches: ['security.ubuntu.com'],
  detail: {
    area: 'updates',
    packages: [{ name: 'openssl', from: '3.0.13-0ubuntu3.4', to: '3.0.13-0ubuntu3.5', security: true }],
    refreshedAt: '2026-11-14T10:00:00.000Z',
  },
  createdAt: '2026-11-14T10:00:00.000Z',
  expiresAt: '2026-11-14T10:15:00.000Z',
};

describe('upkeep through the engine (§4.9)', () => {
  it('takes every security update, every update, or packages by name, and nothing a shell could read', () => {
    for (const ok of ['security', 'all', ['openssl', 'libssl3t64', 'linux-image-6.8.0-49-generic']])
      expect(UpdatesSelectionSchema.safeParse(ok).success, String(ok)).toBe(true);
    for (const bad of [[], ['-rf'], ['a;b'], ['OpenSSL'], ['openssl', 'openssl'], 'some'])
      expect(UpdatesSelectionSchema.safeParse(bad).success, String(bad)).toBe(false);
  });

  it('restarts services by name only, never one that reads as an option', () => {
    expect(RestartUnitsSchema.safeParse(['nginx.service', 'php8.3-fpm.service']).success).toBe(true);
    for (const bad of [['nginx'], ['-x.service'], ['a b.service'], ['nginx.timer'], []])
      expect(RestartUnitsSchema.safeParse(bad).success, String(bad)).toBe(false);
  });

  it('adds the four areas to the engine, and their requests to its union', () => {
    expect(SERVER_AREAS.slice(-4)).toEqual(['updates', 'reboot', 'restart', 'monitorWatcher']);
    expect(MANAGED_FILE_AREAS).toContain('monitorWatcher');
    expect(SERVER_CHANGE_ACTIONS).toContain('reboot');
    for (const request of [
      { area: 'updates', packages: 'security' },
      { area: 'reboot' },
      { area: 'restart', units: ['nginx.service'] },
      { area: 'monitorWatcher', action: 'install', config },
      { area: 'monitorWatcher', action: 'remove' },
    ])
      expect(ServerChangeRequestSchema.safeParse(request).success, request.area).toBe(true);
    expect(ServerChangeRequestSchema.safeParse({ area: 'reboot', when: 'now' }).success).toBe(false);
  });

  it('parses a plan, its operations bounded, its versions apt’s characters only', () => {
    expect(MonitorChangePlanSchema.parse(plan)).toEqual(plan);
    const bad = (patch: Partial<MonitorChangePlan>) =>
      MonitorChangePlanSchema.safeParse({ ...plan, ...patch }).success;
    expect(bad({ operations: Array.from({ length: 201 }, () => plan.operations[0]!) })).toBe(false);
    const detail = plan.detail as Extract<MonitorChangePlan['detail'], { area: 'updates' }>;
    expect(bad({ detail: { ...detail, packages: [{ ...detail.packages[0]!, to: '1.0;rm -rf /' }] } })).toBe(
      false,
    );
    expect(
      MonitorRebootSchema.safeParse({
        serverId: 's1',
        jobId: null,
        state: 'returning',
        at: '2026-11-14T10:01:00.000Z',
        expectedKernel: '6.8.0-49-generic',
        kernel: null,
        servicesDown: [],
        changedAt: '2026-11-14T10:01:30.000Z',
      }).success,
    ).toBe(true);
  });
});

describe('the watcher and its channels (§4.10)', () => {
  it('writes only managed paths, never the channels file', () => {
    for (const path of [
      '/usr/local/lib/exe/monitor-watch.sh',
      '/etc/exe/monitor-watch.conf',
      '/etc/systemd/system/exe-monitor-watch.service',
      '/etc/systemd/system/exe-monitor-watch.timer',
    ])
      expect(ManagedPathSchema.safeParse(path).success, path).toBe(true);
    expect(ManagedPathSchema.safeParse('/etc/exe/monitor-channels.conf').success).toBe(false);
  });

  it('configures the app’s rules, its units and plain log paths, and which channels are on: never an address', () => {
    expect(MonitorWatcherConfigSchema.parse(config)).toEqual(config);
    const bad = (patch: object) => MonitorWatcherConfigSchema.safeParse({ ...config, ...patch }).success;
    expect(bad({ channels: { webhook: 'slack', email: false, url: 'https://hooks.example/x' } })).toBe(false);
    expect(bad({ units: ['-rf.service'] })).toBe(false);
    expect(bad({ sources: [{ ...config.sources[0], path: '/var/log/../../etc/shadow' }] })).toBe(false);
    expect(bad({ sources: [{ ...config.sources[0], path: '/var/log/a b.log' }] })).toBe(false);
    expect(bad({ perHour: 61 })).toBe(false);
  });

  it('takes a webhook as an https URL with nothing a config line could be bent with', () => {
    const webhook = MONITOR_METHODS['monitor.channels.setWebhook'].params;
    const ok = (secret: string, onMyNetwork = false) =>
      webhook.safeParse({ serverId: 's1', format: 'json', secret, onMyNetwork }).success;
    expect(ok('https://hooks.slack.com/services/T0/B0/x')).toBe(true);
    expect(ok('http://hooks.example.com/x')).toBe(false);
    expect(ok('https://user:pass@hooks.example.com/x')).toBe(false);
    expect(ok('https://hooks.example.com/x"y')).toBe(false);
    expect(ok('https://hooks.example.com/x\\y')).toBe(false);
    expect(ok(`https://hooks.example.com/${'x'.repeat(2048)}`)).toBe(false);
    expect(ok('https://10.0.0.5/hook')).toBe(false);
    expect(ok('https://10.0.0.5/hook', true)).toBe(true);
    expect(
      webhook.safeParse({ serverId: 's1', format: 'teams', secret: 'https://a.example/x' }).success,
    ).toBe(false);
  });

  it('takes one plain e-mail address', () => {
    const email = MONITOR_METHODS['monitor.channels.setEmail'].params;
    expect(email.safeParse({ serverId: 's1', secret: 'ops@example.com' }).success).toBe(true);
    for (const bad of [
      'Ops <ops@example.com>',
      'ops@example.com\nBcc: x@y.z',
      'a@b.c, d@e.f',
      'not-an-address',
    ])
      expect(email.safeParse({ serverId: 's1', secret: bad }).success, bad).toBe(false);
  });

  it('carries no channel address in any result or event', () => {
    const keys = (schema: z.ZodType): string[] => {
      const found: string[] = [];
      const walk = (node: unknown): void => {
        if (Array.isArray(node)) node.forEach(walk);
        else if (node !== null && typeof node === 'object')
          for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
            if (key === 'properties' && value !== null && typeof value === 'object')
              found.push(...Object.keys(value));
            walk(value);
          }
      };
      walk(z.toJSONSchema(schema, { unrepresentable: 'any', io: 'output' }));
      return found;
    };
    const schemas = [
      ...Object.values(MONITOR_METHODS).map((spec) => spec.result as z.ZodType),
      ...Object.values(MONITOR_EVENTS).map((spec) => spec.payload as z.ZodType),
    ];
    // The walk sees nested fields: the watcher's webhook shows its host and whether it is set.
    expect(keys(MONITOR_METHODS['monitor.watcher.get'].result as z.ZodType)).toEqual(
      expect.arrayContaining(['host', 'set', 'format']),
    );
    for (const schema of schemas)
      expect(keys(schema).filter((key) => ['secret', 'url', 'address', 'webhookUrl'].includes(key))).toEqual(
        [],
      );
  });
});

describe('what the rest of the contract gains', () => {
  it('keeps the moved change-set names where they were, as the same values', () => {
    expect(ServerOperationSchema).toBe(operations.ServerOperationSchema);
    expect(ManagedPathSchema).toBe(operations.ManagedPathSchema);
    expect(DeployRungInfoSchema).toBe(operations.DeployRungInfoSchema);
    expect(withHeartbeatUrl).toBe(withServerUrlSecret);
    expect(HeartbeatUrlSchema.safeParse({ secret: 'https://hc-ping.com/x' }).success).toBe(true);
  });

  it('refuses with reasons both applets name, and alerts on a reboot that went wrong', () => {
    for (const reason of [
      'noUpdates',
      'updatesWouldRemove',
      'unitNotRestartable',
      'noRebootScheduled',
    ] as const) {
      expect(MONITOR_REFUSALS).toContain(reason);
      expect(DEPLOY_SERVER_REASONS).toContain(reason);
    }
    expect(MONITOR_REFUSALS).toContain('sudoRequired');
    expect(MONITOR_SWITCHABLE_RULES).toContain('rebootFailed');
    expect(defaultMonitorRules().rebootFailed).toEqual({ enabled: true });
  });
});

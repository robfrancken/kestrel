import { brand } from '@suite/brand';
import {
  defaultMonitorRules,
  ServerChangeRequestSchema,
  type MonitorWatcherChangeRequest,
  type MonitorWatcherConfig,
  type Server,
  type ServerProbe,
} from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import type { PlannedOperation } from '#core/applets/deploy/changes/area';
import { AREAS } from '#core/applets/deploy/changes/areas';
import { monitorWatcher } from '#core/applets/deploy/changes/areas/monitor-watcher';
import { bodyHash, stampHeader } from '#core/applets/deploy/changes/header';
import type { LiveFile } from '#core/applets/deploy/changes/read';
import { buildJobScript, checkOperations, isSecretFile } from '#core/applets/deploy/changes/script';
import { managedArea, managedMode } from '#core/applets/deploy/changes/templates';
import { jobFiles, jobRunDir } from '#core/applets/deploy/jobs/protocol';
import {
  MONITOR_CHANNEL_KEYS,
  MONITOR_WATCH,
  MONITOR_WATCH_FILES,
  watchConfigBody,
  watchScriptBody,
  watchServiceBody,
  watchTimerBody,
} from '#core/servers/monitor-watch';
import { asOperations } from '../provision/fixtures';

// The `monitorWatcher` area (monitor applet design §4.10, MON-35–MON-37; WP 16.20): the watcher's script, config and
// units, as a change set at provisioning's class. Where its channels go is a secret: no operation, diff or record holds
// the webhook URL or the e-mail address; the engine writes the channels file over stdin before the job.

const exe = brand.executableName;
const URL = 'https://hooks.slack.com/services/T0/B0/secret-token';
const MAIL = 'ops@example.com';
const MARKER = '0123456789abcdef0123456789abcdef';
const TIMER_UNIT = `${exe}-monitor-watch.timer`;

const server = { id: 'srv1', name: 'web-1', user: 'deploy', environment: 'production' } as Server;
const probe = {
  os: { id: 'ubuntu', version: '24.04', pretty: 'Ubuntu 24.04.1 LTS' },
  supported: true,
} as ServerProbe;
const config = (channels: MonitorWatcherConfig['channels']): MonitorWatcherConfig => ({
  rules: defaultMonitorRules(),
  units: ['nginx.service'],
  sources: [],
  channels,
  perHour: 6,
});
const INSTALL: MonitorWatcherChangeRequest = {
  area: 'monitorWatcher',
  action: 'install',
  config: config({ webhook: 'slack', email: false }),
};

const managed = (path: string, body: string): LiveFile => {
  const text = stampHeader(path, body, null);
  return { kind: 'file', text, hash: bodyHash(text) };
};
/** The four files as an install with `channels` on left them. */
const installed = (channels = true) =>
  new Map<string, LiveFile>([
    [MONITOR_WATCH.script, managed(MONITOR_WATCH.script, watchScriptBody())],
    [MONITOR_WATCH.conf, managed(MONITOR_WATCH.conf, watchConfigBody(INSTALL.config))],
    [MONITOR_WATCH.service, managed(MONITOR_WATCH.service, watchServiceBody(channels))],
    [MONITOR_WATCH.timer, managed(MONITOR_WATCH.timer, watchTimerBody())],
  ]);

function plan(
  request: MonitorWatcherChangeRequest,
  options: { live?: Map<string, LiveFile>; webhook?: string | null; email?: string | null } = {},
) {
  const secrets = new Map<string, string>();
  if (options.webhook !== null) secrets.set(MONITOR_CHANNEL_KEYS.webhook, options.webhook ?? URL);
  if (options.email != null) secrets.set(MONITOR_CHANNEL_KEYS.email, options.email);
  return monitorWatcher.plan({
    request: ServerChangeRequestSchema.parse(request) as MonitorWatcherChangeRequest,
    server,
    probe,
    privilege: 'sudo',
    environment: null,
    appUser: null,
    live: options.live ?? new Map(),
    secrets,
  });
}

const shown = (operations: readonly PlannedOperation[]) =>
  operations.map((op) =>
    op.kind === 'file'
      ? `${op.body === null ? 'remove' : `write ${op.mode}`} ${op.path}`
      : op.kind === 'command'
        ? op.argv.join(' ')
        : op.kind,
  );

describe('the monitorWatcher area', () => {
  it('is the engine’s, writes only managed paths of its own, and reads both channels', () => {
    expect(AREAS.monitorWatcher).toBe(monitorWatcher);
    for (const path of MONITOR_WATCH_FILES) expect(managedArea(path), path).toBe('monitorWatcher');
    expect(managedMode(MONITOR_WATCH.script)).toBe('0755');
    expect(managedMode(MONITOR_WATCH.conf)).toBe('0644');
    expect(monitorWatcher.reads({ area: 'monitorWatcher', action: 'remove' }, null)).toEqual({
      paths: [...MONITOR_WATCH_FILES],
      appUser: false,
      secrets: ['monitorWebhook', 'monitorEmail'],
    });
    expect(isSecretFile(MONITOR_WATCH.channels)).toBe(true);
    expect(isSecretFile(`/etc/${exe}/monitor-watch.conf`)).toBe(false);
  });

  it('installs the script, its config and units, turns the timer on, and hands the channels file to the engine', () => {
    const planned = plan(INSTALL);
    expect(planned.riskClass).toBe('provision');
    expect(shown(planned.operations)).toEqual([
      `write 0755 ${MONITOR_WATCH.script}`,
      `write 0644 ${MONITOR_WATCH.conf}`,
      `write 0644 ${MONITOR_WATCH.service}`,
      `write 0644 ${MONITOR_WATCH.timer}`,
      'systemctl daemon-reload',
      `systemctl enable --now ${TIMER_UNIT}`,
    ]);
    expect(planned.secretFiles).toEqual([{ path: MONITOR_WATCH.channels, text: `webhook\t${URL}\n` }]);
    expect(planned.serverReaches).toEqual(['hooks.slack.com']);
    expect(JSON.stringify(planned.operations)).not.toContain('secret-token');
    expect(() => checkOperations(asOperations(planned.operations))).not.toThrow();
  });

  it('refuses a channel on with no address, and turns the credential off with every channel', () => {
    expect(() => plan(INSTALL, { webhook: null })).toThrow(
      expect.objectContaining({ data: { reason: 'channelMissing' } }),
    );
    const quiet = plan({ ...INSTALL, config: config({ webhook: null, email: false }) }, { webhook: null });
    expect(quiet.secretFiles).toBeUndefined();
    expect(quiet.dropSecrets).toEqual([MONITOR_WATCH.channels]);
    const service = quiet.operations.find((op) => op.kind === 'file' && op.path === MONITOR_WATCH.service);
    expect(service?.kind === 'file' && service.body).not.toContain('LoadCredential');
    const both = plan({ ...INSTALL, config: config({ webhook: 'json', email: true }) }, { email: MAIL });
    expect(both.secretFiles?.[0]?.text).toBe(`webhook\t${URL}\nemail\t${MAIL}\n`);
    expect(both.serverReaches).toEqual(['hooks.slack.com', 'sendmail']);
  });

  it('rewrites only what changed, and leaves a running timer alone', () => {
    const apply: MonitorWatcherChangeRequest = {
      area: 'monitorWatcher',
      action: 'apply',
      config: { ...INSTALL.config, perHour: 3 },
    };
    expect(shown(plan(apply, { live: installed() }).operations)).toEqual([
      `write 0644 ${MONITOR_WATCH.conf}`,
    ]);
    expect(() => plan(apply)).toThrow(expect.objectContaining({ data: { reason: 'notManaged' } }));
  });

  it('removes its timer first, then what it kept and its files, and drops the channels file once the job ended well', () => {
    const removed = plan({ area: 'monitorWatcher', action: 'remove' }, { live: installed() });
    expect(shown(removed.operations)).toEqual([
      `systemctl disable --now ${TIMER_UNIT}`,
      `rm -rf -- ${MONITOR_WATCH.stateDir}`,
      `remove ${MONITOR_WATCH.timer}`,
      `remove ${MONITOR_WATCH.service}`,
      `remove ${MONITOR_WATCH.conf}`,
      `remove ${MONITOR_WATCH.script}`,
      'systemctl daemon-reload',
    ]);
    expect(removed.dropSecrets).toEqual([MONITOR_WATCH.channels]);
    expect(() => checkOperations(asOperations(removed.operations))).not.toThrow();
    const job = buildJobScript({
      jobId: 'job_1',
      marker: MARKER,
      files: jobFiles(jobRunDir('/home/deploy', 'job_1')),
      lockDir: `/run/lock/${exe}-server`,
      by: 'Ada',
      privilege: 'sudo',
      operations: asOperations(removed.operations),
      dropSecrets: removed.dropSecrets ?? [],
    });
    expect(job.text).toContain(`JOB_SECRETS_DROP=('${MONITOR_WATCH.channels}')`);
  });

  it('never removes anything else with rm', () => {
    expect(() =>
      checkOperations(
        asOperations([
          { kind: 'command', argv: ['rm', '-rf', '--', `/var/lib/${exe}-monitor`], why: 'remove' },
        ]),
      ),
    ).toThrow();
  });
});

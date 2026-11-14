import { suiteError, type MonitorWatcherChangeRequest, type Server } from '@suite/contracts';

import { refusal } from '#core/applets/deploy/refusals';
import {
  channelsBody,
  MONITOR_CHANNEL_KEYS,
  MONITOR_WATCH,
  MONITOR_WATCH_FILES,
  watchConfigBody,
  watchScriptBody,
  watchServiceBody,
  watchTimerBody,
} from '#core/servers/monitor-watch';
import type { AreaModule, PlannedFile } from '../area';
import type { LiveFile } from '../read';
import { command, managedMode, rootFile, unsafeValue } from '../templates';
import { managedBody } from './provision/module';

// The `monitorWatcher` area (monitor applet design §4.10, MON-35–MON-37; WP 16.20): the monitor watcher, which keeps
// checking the Server while the app is closed. `install` writes its script, its config, and the service and timer
// that run it every 5 minutes as the monitor login, never root, then turns the timer on; `apply` rewrites what changed
// (the config, when the app's rules or the channels did); `remove` turns the timer off, takes away what the watcher
// kept, then its files. Each is a change set at provisioning's risk class.
//
// Where a channel goes is a secret: monitor.channels.* take the webhook URL and the e-mail address write-only, and the
// core keeps them encrypted (servers/monitor-watch.ts MONITOR_CHANNEL_KEYS). The area renders the channels file from
// them and hands the engine its text (`secretFiles`): the engine binds a salted digest of both into the hash and
// writes the file over stdin, root's and 0600, before the job (plan.ts, jobs/secrets.ts), so no change set, diff, job
// log, record or hash holds them. The service reads the file as a credential, and only while a channel is on. The
// config names which channels are on, never where they go. The URL and address are checked again where they meet the
// file's lines, and refused, never escaped.

const { script, conf, service, timer, channels: CHANNELS, unit, stateDir } = MONITOR_WATCH;
const TIMER = `${unit}.timer`;

/** A file of root's in its own mode (templates.ts managedMode): the script 0755, the rest 0644. */
const file = (path: string, body: string | null): PlannedFile => ({
  ...rootFile(path, body),
  mode: managedMode(path),
});

const present = (live: LiveFile | undefined): boolean => live !== undefined && live.kind !== 'absent';

/** INVALID_INPUT `channelMissing`: a channel is on and the core holds no address for it (cleared since). */
const missing = (channel: 'webhook' | 'email', server: Server) =>
  suiteError(
    'INVALID_INPUT',
    `The watcher on ${server.name} has its ${channel === 'webhook' ? 'webhook' : 'e-mail'} on, with no address yet`,
    { data: { reason: 'channelMissing' }, hint: 'Set where it goes, then plan again.' },
  );

export const monitorWatcher: AreaModule<MonitorWatcherChangeRequest> = {
  // Every action reads the channels: a remove drops their file, which the engine allows only from secrets it read.
  reads: () => ({
    paths: [...MONITOR_WATCH_FILES],
    appUser: false,
    secrets: [MONITOR_CHANNEL_KEYS.webhook, MONITOR_CHANNEL_KEYS.email],
  }),

  plan({ request, server, live, secrets }) {
    const installed = MONITOR_WATCH_FILES.some((path) => present(live.get(path)));
    const timerLive = live.get(timer)?.kind === 'file';
    if (request.action !== 'install' && !installed)
      throw refusal('INVALID_INPUT', 'notManaged', `${server.name} has no monitor watcher to change`);

    const detail = { area: 'monitorWatcher', action: request.action } as const;
    if (request.action === 'remove')
      return {
        riskClass: 'provision',
        detail,
        operations: [
          // Off first: systemctl disables a timer only while its file is there. Then what it kept: the job's commands
          // all run before its files or all after its reload.
          ...(timerLive ? [command('stop', 'systemctl', 'disable', '--now', TIMER)] : []),
          command('remove', 'rm', '-rf', '--', stateDir),
          ...[...MONITOR_WATCH_FILES]
            .reverse()
            .filter((path) => present(live.get(path)))
            .map((path) => file(path, null)),
          command('reload', 'systemctl', 'daemon-reload'),
        ],
        // Once the job ended well: a remove that failed leaves a watcher that still sends.
        dropSecrets: [CHANNELS],
      };

    const { config } = request;
    const webhook =
      config.channels.webhook === null ? null : (secrets?.get(MONITOR_CHANNEL_KEYS.webhook) ?? null);
    if (config.channels.webhook !== null && webhook === null) throw missing('webhook', server);
    const email = config.channels.email ? (secrets?.get(MONITOR_CHANNEL_KEYS.email) ?? null) : null;
    if (config.channels.email && email === null) throw missing('email', server);
    const channels = webhook === null && email === null ? null : channelsBody({ webhook, email });
    if (channels === null && (webhook !== null || email !== null)) throw unsafeValue('channels');

    const files = [
      file(script, watchScriptBody()),
      file(conf, watchConfigBody(config)),
      file(service, watchServiceBody(channels !== null)),
      file(timer, watchTimerBody()),
    ].filter((one) => managedBody(live, one.path) !== one.body);
    const units = files.some((one) => one.path === service || one.path === timer);
    return {
      riskClass: 'provision',
      detail,
      operations: [
        ...files,
        ...(units ? [command('reload', 'systemctl', 'daemon-reload')] : []),
        ...(timerLive ? [] : [command('enable', 'systemctl', 'enable', '--now', TIMER)]),
      ],
      // Where the Server itself sends: the webhook's host, never its path, and its own mail relay.
      serverReaches: [
        ...(webhook === null ? [] : [new URL(webhook).hostname]),
        ...(email === null ? [] : ['sendmail']),
      ],
      ...(channels === null
        ? { dropSecrets: [CHANNELS] }
        : { secretFiles: [{ path: CHANNELS, text: channels }] }),
    };
  },
};

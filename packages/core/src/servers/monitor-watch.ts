import { brand } from '@suite/brand';
import {
  MONITOR_SWITCHABLE_RULES,
  MonitorWatcherConfigSchema,
  withServerEmailSecret,
  withServerUrlSecret,
  type MonitorWatcherConfig,
} from '@suite/contracts';

import { MONITOR_READ } from './root-reads';

// The monitor watcher (monitor applet design §4.10, MON-35–MON-37; WP 16.20), shared by the applet that installs it
// ({applet.deploy}'s `monitorWatcher` area) and the one that reads what it found ({applet.monitor}), so neither imports
// the other: its files, the text of its config, which both write and read, the text of its channels file, and its
// units. The script (monitor-watch.sh) runs every 5 minutes as the monitor login, never root, sandboxed by its unit:
// it reads its config as its first argument, its channels as a credential systemd loads from a file only root reads,
// and keeps what it found in its own state folder, which every login can read (facts only: no address, no log line).

const exe = brand.executableName;

export const MONITOR_WATCH = {
  /** The script, root's, 0755. */
  script: `/usr/local/lib/${exe}/monitor-watch.sh`,
  /** Rules, units, sources, which channels are on and the hourly limit (0644): never where a channel goes. */
  conf: `/etc/${exe}/monitor-watch.conf`,
  /** The webhook URL and the e-mail address: root's, 0600, written over stdin, never a managed path. */
  channels: `/etc/${exe}/monitor-channels.conf`,
  unit: `${exe}-monitor-watch`,
  service: `/etc/systemd/system/${exe}-monitor-watch.service`,
  timer: `/etc/systemd/system/${exe}-monitor-watch.timer`,
  /**
   * systemd's StateDirectory for the unit, the login's own: samples.tsv, alerts.tsv and last-run. Not the login's
   * home (`/var/lib/<exe>-monitor`), which only it can enter, so the app reads it whichever login watches.
   */
  stateDir: `/var/lib/${exe}-monitor-watch`,
  /**
   * The Server's sendmail, which e-mail goes through, and Postfix's setgid postdrop, which Postfix's sendmail hands
   * mail to: under the unit's NoNewPrivileges, a sendmail that is setuid or setgid itself (Exim's, Sendmail's) or
   * Postfix's can't deliver. One that needs no privilege (msmtp-mta's) can.
   */
  sendmail: '/usr/sbin/sendmail',
  postdrop: '/usr/sbin/postdrop',
} as const;

/** The channels' store keys among the Server's secrets: only the core reads them, and only to write the file. */
export const MONITOR_CHANNEL_KEYS = { webhook: 'monitorWebhook', email: 'monitorEmail' } as const;

/** The managed files, in the order an install writes them: the script and its config before the units that run it. */
export const MONITOR_WATCH_FILES = [
  MONITOR_WATCH.script,
  MONITOR_WATCH.conf,
  MONITOR_WATCH.service,
  MONITOR_WATCH.timer,
] as const;

const LIBRARY = loadText();

function loadText(): string {
  // Bundled as text through Vite's `?raw`, like the monitor login's read helper.
  const files = import.meta.glob<string>('./monitor-watch.sh', {
    eager: true,
    query: '?raw',
    import: 'default',
  });
  const text = files['./monitor-watch.sh'];
  if (text === undefined) throw new Error('./monitor-watch.sh is missing from the bundle');
  return text;
}

/** The script's text: static, so its managed hash changes only with the app. */
export const watchScriptBody = (): string => LIBRARY;

/**
 * The config's text, a line each, tab-separated: `perhour`, the channels on (`webhook <format>`, `email on`), each
 * rule's fields (`rule <id> <field> <value>`, so the script reads the thresholds it needs and the app reads back
 * every one), the units, then the sources. Checked with the contract's schema first: every value is one its line
 * takes.
 */
export function watchConfigBody(config: MonitorWatcherConfig): string {
  const { rules, units, sources, sites = [], channels, perHour } = MonitorWatcherConfigSchema.parse(config);
  const lines = ['version\t1', `perhour\t${perHour}`];
  if (channels.webhook !== null) lines.push(`webhook\t${channels.webhook}`);
  if (channels.email) lines.push('email\ton');
  for (const id of MONITOR_SWITCHABLE_RULES)
    for (const [field, value] of Object.entries(rules[id]))
      lines.push(`rule\t${id}\t${field}\t${String(value)}`);
  for (const unit of units) lines.push(`unit\t${unit}`);
  // `-` for no expected status: a tab-separated field bash reads is never empty.
  for (const { name, path, tls, port, expect } of sites)
    lines.push(`site\t${name}\t${path}\t${tls ? 1 : 0}\t${port}\t${expect ?? '-'}`);
  for (const source of sources) lines.push(`source\t${source.id}\t${source.kind}\t${source.path}`);
  return `${lines.join('\n')}\n`;
}

const FIELD = /^[A-Za-z][A-Za-z0-9]{0,31}$/;
const RULE_IDS: ReadonlySet<string> = new Set(MONITOR_SWITCHABLE_RULES);

/** A rule field's value as the config writes it: `true`, `false` or a number. */
function valueOf(text: string): boolean | number | null {
  if (text === 'true' || text === 'false') return text === 'true';
  return /^\d{1,6}(?:\.\d{1,6})?$/.test(text) ? Number(text) : null;
}

/** The config a file holds (its header and anything else ignored), or null when it isn't one the schema takes. */
export function parseWatchConfig(text: string): MonitorWatcherConfig | null {
  const rules = new Map<string, Map<string, boolean | number>>();
  const units: string[] = [];
  const sources: { id: string; kind: string; path: string }[] = [];
  const sites: { name: string; path: string; tls: boolean; port: number; expect: number | null }[] = [];
  let webhook: string | null = null;
  let email = false;
  let perHour: number | null = null;
  for (const line of text.split('\n')) {
    const [key = '', a = '', b = '', c = '', ...rest] = line.split('\t');
    if (key === 'perhour' && /^\d{1,2}$/.test(a)) perHour = Number(a);
    else if (key === 'webhook') webhook = a;
    else if (key === 'email') email = a === 'on';
    else if (key === 'unit') units.push(a);
    else if (key === 'source' && rest.length === 0) sources.push({ id: a, kind: b, path: c });
    else if (key === 'site' && rest.length === 2 && /^[01]$/.test(c) && /^\d{1,5}$/.test(rest[0] ?? '')) {
      const expect = rest[1] === '-' ? null : Number(rest[1]);
      sites.push({ name: a, path: b, tls: c === '1', port: Number(rest[0]), expect });
    } else if (key === 'rule' && RULE_IDS.has(a) && FIELD.test(b)) {
      const value = valueOf(c);
      if (value === null) return null;
      const fields = rules.get(a) ?? new Map<string, boolean | number>();
      fields.set(b, value);
      rules.set(a, fields);
    }
  }
  const parsed = MonitorWatcherConfigSchema.safeParse({
    rules: Object.fromEntries([...rules].map(([id, fields]) => [id, Object.fromEntries(fields)])),
    units,
    sources,
    ...(sites.length > 0 ? { sites } : {}),
    channels: { webhook, email },
    perHour,
  });
  return parsed.success ? parsed.data : null;
}

const UrlSchema = withServerUrlSecret({});
const EmailSchema = withServerEmailSecret({});

/**
 * The channels file's text: `webhook <url>` and `email <address>`, each checked again with the contract's own rule
 * where it meets the script's line (an address on the Server's network is the user's call, made when it was set).
 * Null when one isn't a value its line takes: the caller refuses it, and never shows it.
 */
export function channelsBody(channels: { webhook: string | null; email: string | null }): string | null {
  const lines: string[] = [];
  if (channels.webhook !== null) {
    if (!UrlSchema.safeParse({ secret: channels.webhook, onMyNetwork: true }).success) return null;
    lines.push(`webhook\t${channels.webhook}`);
  }
  if (channels.email !== null) {
    if (!EmailSchema.safeParse({ secret: channels.email }).success) return null;
    lines.push(`email\t${channels.email}`);
  }
  return lines.length === 0 ? null : `${lines.join('\n')}\n`;
}

/**
 * The service: one run as the monitor login, never root, sandboxed. Its channels come as a credential systemd reads
 * from the root-only file, only when a channel is on (a missing credential fails the unit).
 */
export function watchServiceBody(channels: boolean): string {
  return [
    '[Unit]',
    `Description=${brand.name} monitor watcher: checks this server while the app is closed`,
    'After=network-online.target',
    '',
    '[Service]',
    'Type=oneshot',
    `User=${MONITOR_READ.user}`,
    'Environment=PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    `ExecStart=${MONITOR_WATCH.script} ${MONITOR_WATCH.conf}`,
    ...(channels ? [`LoadCredential=channels:${MONITOR_WATCH.channels}`] : []),
    `StateDirectory=${MONITOR_WATCH.stateDir.slice('/var/lib/'.length)}`,
    'StateDirectoryMode=0755',
    'UMask=0022',
    'ProtectSystem=strict',
    'ProtectHome=yes',
    'PrivateTmp=yes',
    'NoNewPrivileges=yes',
    'Nice=10',
    'TimeoutStartSec=4min',
    '',
  ].join('\n');
}

/** Every 5 minutes on the clock, a run missed while the Server was off made up at boot. */
export function watchTimerBody(): string {
  return [
    '[Unit]',
    `Description=${brand.name} monitor watcher, every 5 minutes`,
    '',
    '[Timer]',
    'OnCalendar=*:0/5',
    'Persistent=true',
    'RandomizedDelaySec=30s',
    '',
    '[Install]',
    'WantedBy=timers.target',
    '',
  ].join('\n');
}

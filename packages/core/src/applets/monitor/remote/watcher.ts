import {
  MONITOR_SEVERITIES,
  MONITOR_SITE_NAME_PATTERN,
  MONITOR_UNIT_PATTERN,
  MonitorSitePathSchema,
  type ManagedDrift,
  type MonitorSampleValue,
  type MonitorSeverity,
} from '@suite/contracts';

import { count, decimal, type Framed } from '#core/servers/frame';
import { MONITOR_WATCH_FILES, parseWatchConfig } from '#core/servers/monitor-watch';
import type { WatcherAlert, WatcherRead } from '../seams';

// The monitor watcher as the Server has it (monitor applet design §4.10, MON-35–MON-37; WP 16.20), from mon_watcher's
// frames: its managed files' hashes, its config, when it last ran, what it fired and sent, and its samples. The state
// is the watcher's, which runs as the monitor login: every field is checked here, and a line that doesn't fit is left
// out, never shown as it came.

/** The rules the watcher judges, and what each one's subject is. */
const SUBJECTS: Readonly<Record<WatcherAlert['ruleId'], (subject: string) => boolean>> = {
  serviceDown: (subject) => MONITOR_UNIT_PATTERN.test(subject),
  disk: (subject) => MOUNT.test(subject),
  kernel: (subject) => subject === '',
  securityUpdates: (subject) => subject === '',
  certificate: (subject) => HOST.test(subject),
  siteDown: (subject) => isSiteKey(subject),
};
// eslint-disable-next-line no-control-regex
const MOUNT = /^\/[^\u0000-\u001f\u007f]{0,255}$/;
const HOST = /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/;
const SEVERITIES: ReadonlySet<string> = new Set(MONITOR_SEVERITIES);
/** A site check's key, `<name><path>`: a name as nginx's scan takes it, then a plain path. */
function isSiteKey(key: string): boolean {
  const at = key.indexOf('/');
  return (
    at > 0 &&
    MONITOR_SITE_NAME_PATTERN.test(key.slice(0, at)) &&
    MonitorSitePathSchema.safeParse(key.slice(at)).success
  );
}

const none = (series: string): boolean => series === '';
const mount = (series: string): boolean => MOUNT.test(series);

/** The metrics the watcher keeps, and what each one's series is: none, a mount, or a site check's key. */
const METRICS: ReadonlyMap<string, (series: string) => boolean> = new Map([
  ['load.1', none],
  ['mem.used', none],
  ['cpu.busy', none],
  ['disk.used', mount],
  ['disk.inodes', mount],
  ['site.status', isSiteKey],
  ['site.ms', isSiteKey],
]);
const TITLE_MAX = 200;
const HASH = /^[0-9a-f]{64}$/;

const isRule = (rule: string): rule is WatcherAlert['ruleId'] => Object.hasOwn(SUBJECTS, rule);

function parseAlert(line: string): WatcherAlert | null {
  const [
    rule = '',
    subject = '',
    severity = '',
    state = '',
    fired,
    sent = '',
    via = '',
    size,
    ,
    ,
    title = '',
  ] = line.split('\t');
  if (line.split('\t').length !== 11 || !isRule(rule) || !SUBJECTS[rule](subject)) return null;
  if (!SEVERITIES.has(severity) || (state !== 'firing' && state !== 'resolved')) return null;
  const firedAt = count(fired);
  const sentAt = sent === '' ? null : count(sent);
  const sentVia = via === 'webhook' || via === 'email' ? via : null;
  const covered = count(size, 1_000_000);
  if (firedAt === null || covered === null || (sent !== '' && sentAt === null)) return null;
  // Sent says how; not sent says nothing.
  if ((sentAt === null) !== (sentVia === null) || title === '' || title.length > TITLE_MAX) return null;
  return {
    ruleId: rule,
    subject: subject === '' ? null : subject,
    severity: severity as MonitorSeverity,
    state,
    firedAt: firedAt * 1000,
    sentAt: sentAt === null ? null : sentAt * 1000,
    via: sentVia,
    size: covered,
    title,
  };
}

/** The samples after `since` (epoch seconds), by when they were taken; none from the future. */
function parseSamples(lines: readonly string[], since: number, now: number): WatcherRead['samples'] {
  const byAt = new Map<number, MonitorSampleValue[]>();
  for (const line of lines) {
    const [at, metric = '', series = '', value, ...rest] = line.split('\t');
    const seconds = count(at);
    const number = decimal(value);
    const fits = METRICS.get(metric);
    if (rest.length > 0 || seconds === null || seconds <= since || seconds * 1000 > now) continue;
    if (fits === undefined || number === null || number < 0 || number > 1e6 || !fits(series)) continue;
    const values = byAt.get(seconds) ?? [];
    values.push({
      metric: metric as MonitorSampleValue['metric'],
      series: series === '' ? null : series,
      value: number,
    });
    byAt.set(seconds, values);
  }
  return [...byAt].sort(([a], [b]) => a - b).map(([at, values]) => ({ at, values }));
}

export function parseWatcher(framed: Framed, since: number, now: number): WatcherRead {
  const files = new Map<string, WatcherRead['files'][number]['state']>();
  for (const [path = '', header = '', body = ''] of framed.rows('w.file')) {
    if (!(MONITOR_WATCH_FILES as readonly string[]).includes(path) || files.has(path)) continue;
    if (header === 'absent' || header === 'foreign') files.set(path, header);
    else if (HASH.test(header) && HASH.test(body)) files.set(path, { header, body });
  }
  const last = count(framed.value('w.last'));
  return {
    user: framed.value('w.user') === '1',
    sendmail: framed.value('w.sendmail') === '1',
    sendmailPrivileged: framed.value('w.sendmail.privileged') === '1',
    files: MONITOR_WATCH_FILES.map((path) => ({ path, state: files.get(path) ?? 'foreign' })),
    config: framed.has('wconf') ? parseWatchConfig(framed.lines('wconf').join('\n')) : null,
    lastRunAt: last === null || last === 0 ? null : last * 1000,
    alerts: framed.lines('walert').flatMap((line) => parseAlert(line) ?? []),
    samples: parseSamples(framed.lines('wsample'), since, now),
  };
}

/** Whether the watcher is installed (any of its files there), and the worst drift of its files. */
export function watcherDrift(files: WatcherRead['files']): {
  installed: boolean;
  drift: ManagedDrift | null;
} {
  const installed = files.some((file) => file.state !== 'absent');
  if (!installed) return { installed, drift: null };
  const drifts = files.map(({ state }): ManagedDrift =>
    state === 'absent'
      ? 'missing'
      : state === 'foreign'
        ? 'foreign'
        : state.header === state.body
          ? 'none'
          : 'handEdited',
  );
  const worst = (['foreign', 'handEdited', 'missing'] as const).find((drift) => drifts.includes(drift));
  return { installed, drift: worst ?? 'none' };
}

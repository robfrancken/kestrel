import type {
  MonitorAlert,
  MonitorServerState,
  MonitorServerTab,
  MonitorSeverity,
  MonitorVulnSeverity,
  MonitoredServer,
} from '@suite/contracts';
import type { CommonStatusTone } from '@suite/ui-kit';

import { homeAge } from '#app/shell/components/home/age';

// How the monitor applet says a state, a severity, an age and a number (monitor applet design §5): status is words
// plus a soft badge's colour, never colour alone. Shared by the overview and the server page (both features of this
// applet), with their words in the applet's locale file.

/** A server's badge: its words' key (`monitor.state.<key>`) and tone. Muted wins over a calm state, not a problem. */
export function stateLook(server: Pick<MonitoredServer, 'state' | 'mutedUntil'>): {
  key: string;
  tone: CommonStatusTone;
} {
  const STATES: Record<MonitorServerState, { key: string; tone: CommonStatusTone }> = {
    checking: { key: 'checking', tone: 'neutral' },
    ok: { key: 'ok', tone: 'success' },
    attention: { key: 'attention', tone: 'warning' },
    problem: { key: 'problem', tone: 'danger' },
    unreachable: { key: 'unreachable', tone: 'danger' },
    needsSignIn: { key: 'needsSignIn', tone: 'warning' },
    hostKeyChanged: { key: 'hostKeyChanged', tone: 'danger' },
  };
  const look = STATES[server.state];
  return server.mutedUntil !== null && (server.state === 'ok' || server.state === 'attention')
    ? { key: 'muted', tone: 'neutral' }
    : look;
}

const SEVERITY_TONES: Record<MonitorSeverity, CommonStatusTone> = {
  critical: 'danger',
  high: 'warning',
  medium: 'warning',
  low: 'neutral',
  info: 'info',
};
export const severityTone = (severity: MonitorSeverity): CommonStatusTone => SEVERITY_TONES[severity];

const VULN_TONES: Record<MonitorVulnSeverity, CommonStatusTone> = { ...SEVERITY_TONES, unknown: 'neutral' };
/** A vulnerability's badge tone; `unknown` (nothing rated it) is neutral, and its words say Unrated. */
export const vulnTone = (severity: MonitorVulnSeverity): CommonStatusTone => VULN_TONES[severity];

const ALERT_TABS: Partial<Record<MonitorAlert['ruleId'], MonitorServerTab>> = {
  serviceDown: 'services',
  kernel: 'updates',
  securityUpdates: 'updates',
  errorSpike: 'errors',
  newErrorGroup: 'errors',
  newLoginAddress: 'logs',
  vulnerability: 'security',
  certificate: 'security',
  endOfLife: 'security',
  hardening: 'security',
};
/** The server page's tab that shows what an alert is about; Health for the rest. */
export const alertTab = (ruleId: MonitorAlert['ruleId']): MonitorServerTab => ALERT_TABS[ruleId] ?? 'health';

/** Most severe first. */
export const SEVERITY_ORDER: readonly MonitorSeverity[] = ['critical', 'high', 'medium', 'low', 'info'];

type T = (key: string, params?: Record<string, unknown>, plural?: number) => string;

/** How long ago, as a sentence part ("20 s ago", "12 minutes ago", "3 days ago"); seconds under a minute. */
export function ago(iso: string, now: Date, t: T): string {
  const seconds = Math.max(0, Math.floor((now.getTime() - Date.parse(iso)) / 1000));
  if (seconds < 60) return t('monitor.age.seconds', { count: seconds }, seconds);
  return homeAge(iso, now, 'long', { now: t('monitor.age.now'), yesterday: t('monitor.age.yesterday') });
}

/** How long something has lasted, from `iso` to now: "for 6 days", "for 2 hours", "for 8 minutes". */
export function lasted(iso: string, now: Date, t: T): string {
  const minutes = Math.max(0, Math.floor((now.getTime() - Date.parse(iso)) / 60_000));
  if (minutes < 60) return t('monitor.age.forMinutes', { count: minutes }, minutes);
  if (minutes < 48 * 60)
    return t('monitor.age.forHours', { count: Math.floor(minutes / 60) }, Math.floor(minutes / 60));
  return t('monitor.age.forDays', { count: Math.floor(minutes / 1440) }, Math.floor(minutes / 1440));
}

/** Whole days from `iso` to now. */
export const daysSince = (iso: string, now: Date): number =>
  Math.max(0, Math.floor((now.getTime() - Date.parse(iso)) / 86_400_000));

const PERCENT = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const DECIMAL = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const COUNT = new Intl.NumberFormat(undefined);

/** "23%"; an em dash when it isn't known. */
export const percent = (value: number | null): string => (value === null ? '—' : `${PERCENT.format(value)}%`);
export const decimal = (value: number | null): string => (value === null ? '—' : DECIMAL.format(value));
export const count = (value: number): string => COUNT.format(value);

/** Bytes in the largest unit that keeps a number of at least 1: "412 MB", "3.8 GB". */
export function bytes(value: number): string {
  const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte'] as const;
  let n = value;
  let unit = 0;
  while (n >= 1024 && unit < units.length - 1) {
    n /= 1024;
    unit += 1;
  }
  return new Intl.NumberFormat(undefined, {
    style: 'unit',
    unit: units[unit],
    unitDisplay: 'short',
    maximumFractionDigits: n < 10 && unit > 0 ? 1 : 0,
  }).format(n);
}

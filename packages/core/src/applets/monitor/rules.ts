import type {
  MonitorDisk,
  MonitorKernel,
  MonitorPendingUpdate,
  MonitorRuleId,
  MonitorRules,
  MonitorSeverity,
} from '@suite/contracts';

import type { MonitorServerPrefs } from '#core/store/types';
import { namedList } from '#core/util/names';
import { SITE_DOWN_CHECKS } from './sites';
import type { StoredService } from './store';

// Monitor applet design §4.11: the Phase 1 rules, as pure functions of what a check just read. Each condition is a
// (rule, subject) that holds now, with the text its alert and notification show: built from names, versions and
// counts only, never a log line. A rule is evaluated only when its check ran, so a cycle doesn't resolve the updates'
// alerts. hostKeyChanged is always on; the others follow the setting and the Server's switch.

const DAY_MS = 86_400_000;

/** What the checks found, each part present only when its check ran this time. */
export interface RuleFacts {
  serverName: string;
  now: number;
  services?: readonly StoredService[];
  disks?: readonly MonitorDisk[];
  /** Samples in a row with available memory under the threshold. */
  memoryLowSamples?: number;
  errors?: {
    /** Error lines in the last 5 minutes, and the median 5-minute count of the last 24 hours. */
    last5: number;
    median5: number;
    /**
     * Groups first seen this check, outside a backfill, with their source's label (never the line: §4.16).
     * `appSource`: an app or PHP-FPM source, the only ones that alert unless the rule says all.
     */
    newGroups: readonly { groupId: string; source: string; appSource: boolean }[];
  };
  updates?: { pending: readonly MonitorPendingUpdate[]; kernel: MonitorKernel };
  /** Checks in a row that couldn't reach the Server. */
  unreachableChecks?: number;
  hostKeyChanged?: boolean;
  /** Accepted sshd logins from an address not seen in the rule's days, not {brand}'s own. */
  newLogins?: readonly { user: string; address: string }[];
  /**
   * Server observability (WP 16.22): each site check's last status, the checks in a row it wasn't answered as
   * expected, and its p95 response time over the slow rule's window.
   */
  sites?: readonly { key: string; status: number; bad: number; p95Ms: number | null }[];
  /** Server observability (WP 16.23): each mount's days until full, where the forecast is good enough. */
  forecasts?: readonly { mount: string; days: number }[];
  /**
   * The Server's last reboot, once it ended (§4.9): `notBack` when it didn't come back, `checkFailed` when it came back
   * on another kernel than planned or with watched services not running.
   */
  reboot?: {
    state: 'done' | 'notBack' | 'checkFailed';
    expectedKernel: string | null;
    kernel: string | null;
    servicesDown: readonly string[];
  };
}

export interface Condition {
  ruleId: MonitorRuleId;
  subject: string | null;
  severity: MonitorSeverity;
  title: string;
  body: string;
  /** How many things the condition covers: a larger set escalates (§4.11). */
  size: number;
  data: Record<string, unknown>;
}

export interface RuleResult {
  evaluated: ReadonlySet<MonitorRuleId>;
  conditions: Condition[];
}

/** serviceDown: a watched service not running in this many checks in a row. */
export const DOWN_CHECKS = 2;
/** unreachable: this many checks in a row. */
export const UNREACHABLE_CHECKS = 3;

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const list = (names: readonly string[]): string => namedList(names, 3);

export function evaluateRules(facts: RuleFacts, rules: MonitorRules, prefs: MonitorServerPrefs): RuleResult {
  const evaluated = new Set<MonitorRuleId>();
  const conditions: Condition[] = [];
  const on = (rule: Exclude<MonitorRuleId, 'hostKeyChanged'>): boolean =>
    prefs.rules[rule] ?? rules[rule].enabled;
  const name = facts.serverName;
  const fire = (condition: Omit<Condition, 'title'> & { title: string }): void => {
    conditions.push({ ...condition, title: `${name} · ${condition.title}` });
  };
  /** Marks the rule evaluated; true when it is on, so its conditions are worth building. */
  const check = (rule: MonitorRuleId, ran: boolean): boolean => {
    if (!ran) return false;
    evaluated.add(rule);
    return rule === 'hostKeyChanged' || on(rule);
  };

  if (check('hostKeyChanged', facts.hostKeyChanged !== undefined) && facts.hostKeyChanged)
    fire({
      ruleId: 'hostKeyChanged',
      subject: null,
      severity: 'critical',
      title: 'Host key changed',
      body: 'The server’s SSH host key no longer matches the one you trusted. Checks are stopped until you review it.',
      size: 1,
      data: {},
    });

  if (
    check('unreachable', facts.unreachableChecks !== undefined) &&
    (facts.unreachableChecks ?? 0) >= UNREACHABLE_CHECKS
  )
    fire({
      ruleId: 'unreachable',
      subject: null,
      severity: 'high',
      title: 'Can’t be reached',
      body: `The last ${plural(facts.unreachableChecks ?? 0, 'check')} couldn’t reach the server.`,
      size: 1,
      data: {},
    });

  if (check('serviceDown', facts.services !== undefined))
    for (const service of facts.services ?? [])
      if (service.watched && service.downChecks >= DOWN_CHECKS)
        fire({
          ruleId: 'serviceDown',
          subject: service.id,
          severity: 'high',
          title: `${service.name} is down`,
          body: `${service.name} is ${service.state} in ${plural(service.downChecks, 'check')} in a row.`,
          size: 1,
          data: { state: service.state, name: service.name },
        });

  if (check('disk', facts.disks !== undefined))
    for (const disk of facts.disks ?? []) {
      const used = disk.sizeBytes > 0 ? Math.round((disk.usedBytes / disk.sizeBytes) * 100) : 0;
      const inodes = disk.inodesPct === null ? 0 : Math.round(disk.inodesPct);
      const worst = Math.max(used, inodes);
      if (worst >= rules.disk.pct)
        fire({
          ruleId: 'disk',
          subject: disk.mount,
          severity: worst >= 98 ? 'critical' : 'high',
          title: `${disk.mount} is ${worst}% full`,
          body:
            inodes > used
              ? `${disk.mount} has used ${inodes}% of its inodes.`
              : `${disk.mount} is ${used}% full.`,
          size: 1,
          data: { pct: worst },
        });
    }

  if (
    check('memory', facts.memoryLowSamples !== undefined) &&
    (facts.memoryLowSamples ?? 0) >= rules.memory.samples
  )
    fire({
      ruleId: 'memory',
      subject: null,
      severity: 'high',
      title: 'Memory is low',
      body: `Less than ${rules.memory.availablePct}% of memory has been available in ${plural(facts.memoryLowSamples ?? 0, 'sample')} in a row.`,
      size: 1,
      data: {},
    });

  if (facts.errors) {
    const { last5, median5, newGroups } = facts.errors;
    if (
      check('errorSpike', true) &&
      last5 >= Math.max(rules.errorSpike.minCount, rules.errorSpike.factor * median5)
    )
      fire({
        ruleId: 'errorSpike',
        subject: null,
        severity: 'high',
        title: `${plural(last5, 'error')} in 5 minutes`,
        body: `Usually about ${Math.round(median5)} in 5 minutes.`,
        size: last5,
        data: { last5, median5 },
      });
    if (check('newErrorGroup', true))
      for (const group of newGroups)
        if (group.appSource || rules.newErrorGroup.allSources)
          fire({
            ruleId: 'newErrorGroup',
            subject: group.groupId,
            severity: 'medium',
            title: `A new error in ${group.source}`,
            body: 'Open it to see the message and where it comes from.',
            size: 1,
            data: {},
          });
  }

  if (facts.updates) {
    const { pending, kernel } = facts.updates;
    if (check('securityUpdates', true)) {
      const due = facts.now - rules.securityUpdates.days * DAY_MS;
      const waiting = pending
        .filter((u) => u.security && Date.parse(u.firstSeenAt) <= due)
        .map((u) => u.name);
      if (waiting.length > 0)
        fire({
          ruleId: 'securityUpdates',
          subject: null,
          severity: 'high',
          title: `${plural(waiting.length, 'security update')} waiting over ${plural(rules.securityUpdates.days, 'day')}`,
          body: list(waiting),
          size: waiting.length,
          data: { packages: waiting.slice(0, 100) },
        });
    }
    if (check('kernel', true)) {
      const newer = kernel.newestInstalled !== null && kernel.newestInstalled !== kernel.running;
      if (kernel.rebootRequired || newer)
        fire({
          ruleId: 'kernel',
          subject: null,
          severity: 'medium',
          title: newer ? `Reboot needed for kernel ${kernel.newestInstalled}` : 'Reboot needed',
          body:
            kernel.rebootPackages.length > 0
              ? `Asked for by ${list(kernel.rebootPackages)}.`
              : `Running ${kernel.running}.`,
          size: 1,
          data: {},
        });
      else if (kernel.pending !== null)
        fire({
          ruleId: 'kernel',
          subject: null,
          severity: 'medium',
          title: `Kernel update pending (${kernel.pending})`,
          body: `Running ${kernel.running}.`,
          size: 1,
          data: {},
        });
    }
  }

  const { reboot } = facts;
  if (check('rebootFailed', reboot !== undefined) && reboot !== undefined && reboot.state !== 'done') {
    const kernelWrong = reboot.expectedKernel !== null && reboot.kernel !== reboot.expectedKernel;
    fire({
      ruleId: 'rebootFailed',
      subject: null,
      severity: 'high',
      title:
        reboot.state === 'notBack'
          ? 'Didn’t come back after the reboot'
          : 'Came back from the reboot with problems',
      body:
        reboot.state === 'notBack'
          ? 'It didn’t answer over SSH within 10 minutes. Look at it from its provider’s console.'
          : [
              ...(kernelWrong
                ? [`Running kernel ${reboot.kernel ?? 'unknown'}, not ${reboot.expectedKernel}.`]
                : []),
              ...(reboot.servicesDown.length > 0 ? [`Not running: ${list(reboot.servicesDown)}.`] : []),
            ].join(' '),
      size: 1,
      data: { kernel: reboot.kernel, servicesDown: reboot.servicesDown.slice(0, 100) },
    });
  }

  if (check('siteDown', facts.sites !== undefined))
    for (const site of facts.sites ?? [])
      if (site.bad >= SITE_DOWN_CHECKS)
        fire({
          ruleId: 'siteDown',
          subject: site.key,
          severity: 'high',
          title: `${site.key} is down`,
          body:
            site.status === 0
              ? `It didn’t answer in ${plural(site.bad, 'check')} in a row.`
              : `It answered ${site.status} in ${plural(site.bad, 'check')} in a row.`,
          size: 1,
          data: { status: site.status },
        });

  if (check('siteSlow', facts.sites !== undefined))
    for (const site of facts.sites ?? [])
      if (site.p95Ms !== null && site.p95Ms > rules.siteSlow.p95Ms)
        fire({
          ruleId: 'siteSlow',
          subject: site.key,
          severity: 'info',
          title: `${site.key} is slow`,
          body: `Its p95 response time over ${plural(rules.siteSlow.minutes, 'minute')} is ${(site.p95Ms / 1000).toFixed(1)} s.`,
          size: 1,
          data: {},
        });

  if (check('diskForecast', facts.forecasts !== undefined))
    for (const { mount, days } of facts.forecasts ?? [])
      if (days <= rules.diskForecast.days)
        fire({
          ruleId: 'diskForecast',
          subject: mount,
          severity: days <= rules.diskForecast.warnDays ? 'medium' : 'info',
          title: `${mount} will be full in about ${plural(days, 'day')}`,
          body: 'At the rate it filled over the last 7 days.',
          size: 1,
          data: { days },
        });

  if (check('newLoginAddress', facts.newLogins !== undefined))
    for (const login of facts.newLogins ?? [])
      fire({
        ruleId: 'newLoginAddress',
        subject: login.address,
        severity: 'info',
        title: `${login.user} signed in from a new address`,
        body: `${login.address}: not seen in the last ${plural(rules.newLoginAddress.days, 'day')}.`,
        size: 1,
        data: {},
      });

  return { evaluated, conditions };
}

/** Reminder interval in days, for the rules that remind while firing (§4.11). */
export function reminderDays(rule: MonitorRuleId, rules: MonitorRules): number | null {
  if (rule === 'securityUpdates') return rules.securityUpdates.reminderDays;
  if (rule === 'kernel') return rules.kernel.reminderDays;
  return null;
}

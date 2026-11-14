import {
  AUDIT_SEVERITIES,
  MONITOR_HARDENING_FINDINGS_MAX,
  MONITOR_HARDENING_IDS,
  type AuditFix,
  type AuditSeverity,
  type EnvironmentTag,
  type MonitorHardening,
  type MonitorHardeningFinding,
  type MonitorHardeningId,
} from '@suite/contracts';

import { auditFindings, exposedPorts, type AuditInputs } from '#core/servers/audit-findings';
import { nginxOutsideServers } from './remote/discover';
import type { HardeningApp, HardeningRead } from './remote/hardening';

// Hardening (monitor applet design §4.8, MON-26): the checks, judged from the hardening read. SSH's password and root
// logins, unattended upgrades, passwordless sudo and fail2ban are the shared audit's findings (servers/
// audit-findings.ts) under this applet's ids and severities; public ports are the audit's exposed ports, judged by
// port and silenced by the project file's `monitor.expectedPorts`; the firewall counts other firewalls' rules as one.
// The rest are this applet's: the clock, PHP's display_errors in production, each app's debug mode and `.env` mode,
// a `.git` nginx serves, and old TLS protocols. A check the login couldn't run (it needs root, or a tool is missing) is
// `unread`, never passed. Each finding's history: first seen, and fixed (kept 90 days); an unread check's open
// findings stay open.

/** A finding as one read finds it, before its history. */
export type FoundHardening = Omit<MonitorHardeningFinding, 'status' | 'firstSeenAt' | 'fixedAt'>;

export interface HardeningContext {
  /** The Server's own login: its passwordless sudo is how it reads, never a finding. */
  login: string;
  /** The Server record's environment: PHP's display_errors matters in production only. */
  environment: EnvironmentTag;
  /** The linked Projects' `monitor.expectedPorts`. */
  expectedPorts: readonly number[];
  apps: readonly HardeningApp[];
}

/** Databases, caches, search and queues: high when anyone can reach them. */
const DATA_PORTS: ReadonlySet<number> = new Set([3306, 5432, 6379, 11211, 27017, 9200, 5672]);
const WEAK_PROTOCOLS = ['SSLv2', 'SSLv3', 'TLSv1', 'TLSv1.1'];
/** APP_ENV values where debug mode is meant to be on. */
const DEBUG_ENVS: ReadonlySet<string> = new Set(['local', 'testing']);
const KEEP_FIXED_MS = 90 * 86_400_000;

/** The `ssl_protocols` a TLS server block runs with: its own, an included file's, the http block's, or nginx's default. */
function weakProtocols(read: HardeningRead): string[] {
  const { nginx, servers } = read.facts;
  const outside = (text: string | undefined) =>
    text === undefined ? null : nginxOutsideServers(text, 'ssl_protocols');
  const http =
    [...nginx]
      .filter(([file]) => !file.startsWith('/etc/nginx/snippets/') && !file.startsWith('/etc/letsencrypt/'))
      .map(([, text]) => outside(text))
      .findLast((protocols) => protocols !== null) ?? null;
  const weak = new Set<string>();
  for (const server of servers.filter((block) => block.tls)) {
    const included = server.includes
      .map((path) => outside(nginx.get(path.startsWith('/') ? path : `/etc/nginx/${path}`)))
      .findLast((protocols) => protocols !== null);
    for (const protocol of server.sslProtocols ?? included ?? http ?? [])
      if (WEAK_PROTOCOLS.includes(protocol)) weak.add(protocol);
  }
  return WEAK_PROTOCOLS.filter((protocol) => weak.has(protocol));
}

/** What one read finds (most severe first), and the checks it couldn't run. */
export function hardeningFindings(
  read: HardeningRead,
  ctx: HardeningContext,
): { findings: FoundHardening[]; unread: MonitorHardeningId[] } {
  const { audit, facts, firewall, apps: appsRead, plan } = read;
  const found: FoundHardening[] = [];
  const unread = new Set<MonitorHardeningId>();
  const add = (
    id: MonitorHardeningId,
    severity: AuditSeverity,
    subject: string | null,
    fix: AuditFix,
    target: FoundHardening['target'] = null,
  ) => found.push({ id, severity, subject, fix, target });

  const inputs: AuditInputs = { read: audit, ufwInstalled: facts.ufw, firewall, login: ctx.login };
  const shared = auditFindings(inputs);
  // sshd -T needs root.
  if (audit.sshd === null) unread.add('sshPasswordLogin').add('sshRootLogin');
  const passwords = shared.some((finding) => finding.id === 'passwordLogin');
  for (const finding of shared)
    switch (finding.id) {
      case 'passwordLogin':
        add('sshPasswordLogin', 'high', null, 'ssh');
        break;
      case 'rootLogin':
        add('sshRootLogin', audit.sshd?.permitRootLogin === 'yes' ? 'high' : 'info', null, 'ssh');
        break;
      case 'noUnattendedUpgrades':
        add('noUnattendedUpgrades', 'medium', null, 'unattendedUpgrades');
        break;
      case 'sudoNoPassword':
        add('sudoNoPassword', 'info', finding.subject, null);
        break;
      case 'noFail2ban':
        add('noFail2ban', passwords ? 'medium' : 'low', null, 'fail2ban');
        break;
      // firewallOff and openPort are judged below; a reboot and security updates are the Updates tab's.
      default:
        break;
    }
  if (
    audit.sudoUsers.some(
      (user) => user.unprompted === null && user.name !== 'root' && user.name !== ctx.login,
    )
  )
    unread.add('sudoNoPassword');

  // ufw off counts only when no other firewall holds rules; ufw's own state needs root.
  const ufwOn = !facts.ufw ? false : firewall === null ? null : firewall.active;
  if (ufwOn === null || (!ufwOn && audit.foreignRules === null)) unread.add('firewallOff');
  else if (!ufwOn && audit.foreignRules === 0) add('firewallOff', 'high', null, 'firewall');

  for (const { port, through } of exposedPorts(inputs))
    if (!ctx.expectedPorts.includes(port.port))
      add(
        'publicPort',
        through === 'closed' ? 'info' : DATA_PORTS.has(port.port) ? 'high' : 'medium',
        `${port.address}:${port.port}/${port.protocol}`,
        'firewall',
      );

  if (facts.ntp === null) unread.add('timeNotSynced');
  else if (!facts.ntp) add('timeNotSynced', 'low', null, 'time');

  for (const php of facts.php)
    if (php.displayErrors === null) unread.add('phpDisplayErrors');
    else if (php.displayErrors && ctx.environment === 'production')
      add('phpDisplayErrors', 'medium', php.version, null);

  for (const app of ctx.apps) {
    const env = appsRead.envs.get(app.envFile);
    if (!env?.exists) continue;
    if (env.debug === null) unread.add('appDebugInProduction');
    else if (env.debug && !DEBUG_ENVS.has(env.appEnv ?? ''))
      add('appDebugInProduction', 'high', app.name, null, app.target);
    // Readable by others: the last digit's read bit.
    if (env.mode === null) unread.add('envReadable');
    else if ((Number.parseInt(env.mode, 8) & 0o004) !== 0)
      add('envReadable', 'medium', app.name, null, app.target);
  }

  for (const [root, status] of appsRead.git) {
    if (status === null) unread.add('gitInWebRoot');
    else if (status === '200') {
      const app = ctx.apps.find((candidate) => root.startsWith(`${candidate.path}/`));
      add(
        'gitInWebRoot',
        'high',
        plan.roots.find((r) => r.root === root)?.name ?? null,
        null,
        app?.target ?? null,
      );
    }
  }

  const weak = weakProtocols(read);
  if (weak.length > 0) add('weakTlsProtocols', 'low', weak.join(' '), null);

  return {
    findings: found.sort((a, b) => order(a) - order(b)),
    unread: MONITOR_HARDENING_IDS.filter((id) => unread.has(id)),
  };
}

/** Most severe first, then in the contract's order of the checks. */
function order(finding: Pick<MonitorHardeningFinding, 'id' | 'severity'>): number {
  return (
    AUDIT_SEVERITIES.indexOf(finding.severity) * MONITOR_HARDENING_IDS.length +
    MONITOR_HARDENING_IDS.indexOf(finding.id)
  );
}

const rank = (finding: MonitorHardeningFinding): number =>
  (finding.status === 'fixed' ? AUDIT_SEVERITIES.length * MONITOR_HARDENING_IDS.length : 0) + order(finding);

const key = (finding: Pick<MonitorHardeningFinding, 'id' | 'subject'>): string =>
  `${finding.id}\u0000${finding.subject ?? ''}`;

/**
 * This read's findings over the last ones: a finding still there keeps when it was first seen; one gone is fixed now,
 * unless its check couldn't run; fixed ones are kept 90 days. Open first, most severe first; at most 200.
 */
export function mergeHardening(
  previous: MonitorHardening | null,
  found: readonly FoundHardening[],
  unread: readonly MonitorHardeningId[],
  now: number,
): MonitorHardening {
  const at = new Date(now).toISOString();
  const before = new Map((previous?.findings ?? []).map((finding) => [key(finding), finding]));
  const findings: MonitorHardeningFinding[] = found.map((finding) => {
    const was = before.get(key(finding));
    return {
      ...finding,
      status: 'open',
      firstSeenAt: was?.status === 'open' ? was.firstSeenAt : at,
      fixedAt: null,
    };
  });
  const seen = new Set(found.map(key));
  for (const was of previous?.findings ?? []) {
    if (seen.has(key(was))) continue;
    if (was.status === 'open')
      findings.push(unread.includes(was.id) ? was : { ...was, status: 'fixed', fixedAt: at });
    else if (was.fixedAt !== null && now - Date.parse(was.fixedAt) < KEEP_FIXED_MS) findings.push(was);
  }
  return {
    checkedAt: at,
    findings: findings.sort((a, b) => rank(a) - rank(b)).slice(0, MONITOR_HARDENING_FINDINGS_MAX),
    unread: [...unread],
  };
}

import { brand } from '@suite/brand';
import {
  FirewallRuleSchema,
  type DeployRungInfo,
  type FirewallRule,
  type ManagedEnvironment,
  type ManagedFile,
  type ServerArea,
  type ServerChangeAction,
  type ServerChangeRequest,
  type ServerJob,
  type ServerJobState,
  type ServerOperation,
  type ServerPrivilege,
  type ServerService,
} from '@suite/contracts';
import { diffLines as lineOps } from '@suite/ui-kit/line-diff';

// What the Server page shows (deploy Phase 2 plan §3.1–§3.5), as plain functions of the contract's values, so the
// views stay thin and the rules are unit-tested.

export type Tone = 'success' | 'warning' | 'neutral' | 'danger';

export type Translate = (key: string, values?: Record<string, unknown>) => string;

const JOB_TONES: Readonly<Record<ServerJobState, Tone>> = {
  running: 'warning',
  waitingGuard: 'warning',
  succeeded: 'success',
  failed: 'danger',
  reverted: 'danger',
  cancelled: 'neutral',
  detached: 'warning',
};

/** A job's state pill: always shown with the state in words. */
export const jobTone = (state: ServerJobState): Tone => JOB_TONES[state];

/** `detached` isn't final: deploy.jobs.get re-attaches it. */
export const isFinalJob = (state: ServerJobState): boolean =>
  state === 'succeeded' || state === 'failed' || state === 'reverted' || state === 'cancelled';

/** Changes need root or passwordless sudo: {brand} never asks for a sudo password (§3.3). */
export const canChange = (privilege: ServerPrivilege): boolean =>
  privilege === 'root' || privilege === 'sudo';

/**
 * What to do when this login can't change the Server: use another saved record of the same machine (`via`, a deploy
 * user's provisioning login; deploy Phase 3 plan §3.6), or else give the login passwordless sudo.
 */
export const accessHint = (t: Translate, user: string, via: { name: string } | null): string =>
  via ? t('deploy.server.sameMachine', { server: via.name }) : t('deploy.server.sudoHint', { user });

/** One line of facts, the missing ones left out: "PHP 8.3 · TLS · Enabled". */
export const facts = (...parts: (string | null | undefined)[]): string =>
  parts.filter((part): part is string => typeof part === 'string' && part !== '').join(' · ');

/** A change's area and action in words ("Site · apply"): a job's heading, a change set's first facts. */
export const areaAction = (
  t: (key: string) => string,
  area: ServerArea,
  action: ServerChangeAction,
): string => facts(t(`deploy.changes.area.${area}`), t(`deploy.changes.action.${action}`));

/**
 * A change request in words, with what it names: "Site · apply · shop · staging", "PHP · install · 8.4",
 * "Provisioning · Base packages". The heading of a change set wherever one shows; `linked` names a Project.
 */
export function requestLabel(
  t: Translate,
  request: ServerChangeRequest,
  linked: readonly { projectId: string; environmentKey: string; projectName: string }[] = [],
): string {
  if (request.area === 'provision')
    return facts(t('deploy.changes.area.provision'), t(`deploy.provision.step.${request.step}`));
  const parts = [areaAction(t, request.area, 'action' in request ? request.action : 'apply')];
  if ('environmentKey' in request) {
    const env = linked.find(
      (e) => e.projectId === request.projectId && e.environmentKey === request.environmentKey,
    );
    if (env) parts.push(env.projectName);
    parts.push(request.environmentKey);
  }
  if (request.area === 'php') parts.push(request.version);
  if (request.area === 'service') parts.push(request.service);
  if (request.area === 'keepLive') parts.push(request.path);
  if (request.area === 'backup' || request.area === 'heartbeat') parts.push(request.slug);
  if (request.area === 'backup' && request.action === 'remove' && request.purge)
    parts.push(t('deploy.server.backups.withDumps'));
  return facts(...parts);
}

/** The rung a change set or a provisioning plan walks, and where it comes from: "Changes here: confirm (default)". */
export function rungLine(t: Translate, info: DeployRungInfo): string {
  const source =
    info.source === 'team' && info.team
      ? t('deploy.changes.rungSource.teamOf', {
          project: info.team.projectName,
          environment: info.team.environmentKey,
        })
      : t(`deploy.changes.rungSource.${info.source}`);
  return info.rung === 'block'
    ? t('deploy.changes.blocked', { source })
    : t('deploy.changes.rung', { rung: t(`deploy.changes.rungName.${info.rung}`), source });
}

/** Plain words a reader can't split or misread: everything else is single-quoted, as a shell would read it back. */
const PLAIN = /^[A-Za-z0-9_@%+=:,./-]+$/;

/** A command operation as it runs on the Server: `sudo -n -- <argv>` when privileged, for reading only. */
export function commandLine(op: Extract<ServerOperation, { kind: 'command' }>): string {
  const words = op.argv.map((arg) => (PLAIN.test(arg) ? arg : `'${arg.replaceAll("'", `'\\''`)}'`));
  return [...(op.sudo ? ['sudo', '-n', '--'] : []), ...words].join(' ');
}

export type DiffLineKind = 'header' | 'hunk' | 'add' | 'remove' | 'context';

/** Each line of a unified diff with its kind; `---` and `+++` are headers only before the first hunk. */
export function diffLines(diff: string): { kind: DiffLineKind; text: string }[] {
  const lines = diff.split('\n');
  if (lines.at(-1) === '') lines.pop();
  let inHunk = false;
  return lines.map((text) => {
    if (text.startsWith('@@')) {
      inHunk = true;
      return { kind: 'hunk', text };
    }
    if (!inHunk && (text.startsWith('--- ') || text.startsWith('+++ '))) return { kind: 'header', text };
    if (text.startsWith('+')) return { kind: 'add', text };
    if (text.startsWith('-')) return { kind: 'remove', text };
    return { kind: 'context', text };
  });
}

/**
 * Let's Encrypt's legal repository, which links the Subscriber Agreement in force: certbot's `--agree-tos` accepts it
 * for the user when a site is issued a certificate (the #293 note). Opened in the user's browser, never fetched.
 */
export const LETS_ENCRYPT_TERMS = 'https://letsencrypt.org/repository/';

/** A managed file's header (§3.2): its first line names the SHA-256 of the body {applet.deploy} last wrote. */
const HEADER = new RegExp(
  `^[#;] ${brand.executableName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-managed v1 sha256:([0-9a-f]{64})(?:\\s|$)`,
);

/** The hash a managed file's header names; null for any other text. */
export function managedHash(text: string | null): string | null {
  if (text === null) return null;
  const end = text.indexOf('\n');
  return HEADER.exec(end === -1 ? text : text.slice(0, end))?.[1] ?? null;
}

/** A managed file's body: everything after its header line. */
export const bodyOf = (text: string): string => {
  const end = text.indexOf('\n');
  return end === -1 ? '' : text.slice(end + 1);
};

/** The body a job wrote to `path` under the header that names `hash`: the text a hand edit started from. */
export function recordedBody(job: Pick<ServerJob, 'changeSet'>, path: string, hash: string): string | null {
  for (const op of job.changeSet.operations)
    if (op.kind === 'file' && op.path === path && op.after !== null && managedHash(op.after) === hash)
      return bodyOf(op.after);
  return null;
}

const SIGNS = { same: ' ', add: '+', del: '-' } as const;

/**
 * The hand edit Keep live keeps (the #284 review's PR 15 follow-up): `recorded` to `live` as a unified diff, in hunks
 * with three lines of context, for UnifiedDiff; '' when they're the same. Every line keeps its sign.
 */
export function handEditDiff(recorded: string, live: string, context = 3): string {
  const trimmed = (text: string) => (text.endsWith('\n') ? text.slice(0, -1) : text);
  let a = 0;
  let b = 0;
  // Each line with its number on each side (for an added line, the recorded lines before it).
  const rows = lineOps(trimmed(recorded), trimmed(live)).map((op) => {
    if (op.op !== 'add') a += 1;
    if (op.op !== 'del') b += 1;
    return { op, a, b };
  });
  const hunks: [number, number][] = [];
  rows.forEach((row, n) => {
    if (row.op.op === 'same') return;
    const [start, end] = [Math.max(0, n - context), Math.min(rows.length - 1, n + context)];
    const last = hunks.at(-1);
    if (last && start <= last[1] + 1) last[1] = Math.max(last[1], end);
    else hunks.push([start, end]);
  });
  return hunks
    .flatMap(([start, end]) => {
      const lines = rows.slice(start, end + 1);
      const old = lines.filter((row) => row.op.op !== 'add');
      const now = lines.filter((row) => row.op.op !== 'del');
      const first = lines[0] ?? { a: 0, b: 0 };
      return [
        `@@ -${old[0]?.a ?? first.a},${old.length} +${now[0]?.b ?? first.b},${now.length} @@`,
        ...lines.map((row) => `${SIGNS[row.op.op]}${row.op.text}`),
      ];
    })
    .map((line) => `${line}\n`)
    .join('');
}

/** Kilobytes (1024 bytes) in gigabytes, or megabytes below one, to one decimal place, for Intl's unit format. */
export function sizeOf(kb: number): { unit: 'gigabyte' | 'megabyte'; value: number } {
  const mb = kb / 1024;
  const round = (n: number) => Math.round(n * 10) / 10;
  return mb >= 1024 ? { unit: 'gigabyte', value: round(mb / 1024) } : { unit: 'megabyte', value: round(mb) };
}

/** A number in a unit (`megabyte`, `day`…), to one decimal place, as Intl words it here. */
export const unitText = (value: number, unit: string, display: 'short' | 'long' = 'short'): string =>
  new Intl.NumberFormat(undefined, {
    style: 'unit',
    unit,
    unitDisplay: display,
    maximumFractionDigits: 1,
  }).format(value);

/** Uptime in its largest whole unit. */
export function uptimeOf(seconds: number): { unit: 'day' | 'hour' | 'minute'; value: number } {
  if (seconds >= 86_400) return { unit: 'day', value: Math.floor(seconds / 86_400) };
  if (seconds >= 3_600) return { unit: 'hour', value: Math.floor(seconds / 3_600) };
  return { unit: 'minute', value: Math.floor(seconds / 60) };
}

/** A button on a section's row: Review changes for `request`. */
export interface SectionAction {
  testid: string;
  label: string;
  request: ServerChangeRequest;
}

/** One item a Server page section lists; a path or a command line under its title is `code`. */
export interface SectionRow {
  key: string;
  title: string;
  details: { text: string; code?: boolean }[];
  actions?: SectionAction[];
}

/** The PHP versions the PHP section offers to install, from the ondrej/php PPA (D10), newest first. */
export const PHP_VERSIONS = ['8.4', '8.3', '8.2', '8.1'] as const;

/** What a service can do in its state (plan §3.4 "Service"). */
export function serviceActions(
  service: Pick<ServerService, 'installed' | 'active'> | undefined,
): ('install' | 'start' | 'stop' | 'restart' | 'remove')[] {
  if (!service?.installed) return ['install'];
  return service.active ? ['restart', 'stop', 'remove'] : ['start', 'remove'];
}

/** A managed file's header names the Project and environment that wrote it (§3.2). */
export const belongsTo = (
  file: Pick<ManagedFile, 'projectLabel' | 'environmentKey'>,
  env: { projectName: string; environmentKey: string },
): boolean => file.projectLabel === env.projectName && file.environmentKey === env.environmentKey;

/**
 * The change set that rewrites a drifted file from the project file: its area's apply, for its environment. A TLS
 * renewal hook belongs to no environment: a site's certificate rewrites it. Provisioning's files come from the
 * Server's profile, so a provisioning run rewrites them (deploy Phase 3 plan §3.2); a backup's or a heartbeat's come
 * from its own timer's change set (deploy Phase 4 plan §3.4).
 */
export function fileRequest(
  file: Pick<ManagedFile, 'area'>,
  env: ManagedEnvironment | null,
): ServerChangeRequest | null {
  if (env === null || (file.area !== 'site' && file.area !== 'workers' && file.area !== 'cron')) return null;
  return { area: file.area, projectId: env.projectId, environmentKey: env.environmentKey, action: 'apply' };
}

/** A firewall rule as the editor holds it: numbers as typed. */
export interface RuleDraft {
  action: FirewallRule['action'];
  port: string;
  toPort: string;
  proto: FirewallRule['proto'];
  from: string;
  comment: string;
}

export const draftOf = (rule: FirewallRule): RuleDraft => ({
  ...rule,
  port: String(rule.port),
  toPort: rule.toPort === null ? '' : String(rule.toPort),
});

export const BLANK_RULE: Readonly<RuleDraft> = {
  action: 'allow',
  port: '',
  toPort: '',
  proto: 'tcp',
  from: 'any',
  comment: '',
};

const portOf = (text: string): number => (/^\d{1,5}$/.test(text.trim()) ? Number(text.trim()) : Number.NaN);

/** The rule a draft says, by the contract's own schema, or the first field it gets wrong. */
export function ruleOf(draft: RuleDraft): { rule: FirewallRule } | { field: keyof RuleDraft } {
  const parsed = FirewallRuleSchema.safeParse({
    action: draft.action,
    port: portOf(draft.port),
    toPort: draft.toPort.trim() === '' ? null : portOf(draft.toPort),
    proto: draft.proto,
    from: draft.from.trim(),
    comment: draft.comment.trim(),
  });
  if (parsed.success) return { rule: parsed.data };
  const field = parsed.error.issues[0]?.path[0];
  return { field: typeof field === 'string' && field in BLANK_RULE ? (field as keyof RuleDraft) : 'port' };
}

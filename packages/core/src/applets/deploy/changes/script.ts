import { brand } from '@suite/brand';
import {
  DEPLOY_ID_PATTERN,
  SERVER_OPERATIONS_MAX,
  ServerOperationSchema,
  type ServerJobStepId,
  type ServerOperation,
} from '@suite/contracts';

import { shellQuote } from '#core/util/shell-quote';
import type { RootPrivilege } from '../jobs/privilege';
import { checkRunDir } from '../jobs/protocol';
import type { DetachedFiles } from '../runner/detached';
import { isManagedPath } from './templates';

// The change-set job's script builder (deploy Phase 2 plan §3.1, §2 choice 4): one pure function from an approved
// change set to the bash text that runs on the Server, the named builder `suite/no-shell-string` asks for. Every value
// goes into a JOB_* assignment as one shellQuote'd word (arrays with their operation's index), and the body after
// apply.sh, the static library, is one line per step and per operation, in the change set's order: what runs as root is
// exactly what the change set shows, plus the library's fixed file handling. The operations are checked again here,
// where they meet bash, though the engine built them.
//
// The order is the change set's: packages, then commands that come before the files (certbot issuing a certificate the
// new site file names), the files and the site's link, the validators, the reloads, then commands that come after them
// (certbot deleting a certificate no file names any more). A change set has commands on one side of the files only, and
// one that reloads files it wrote must validate them first.
//
// A firewall change set (§3.5) is ufw argv only, and never runs without its guard: the job checks ufw's rule files
// against their hashes as planned, arms the timed revert, runs the argv (each refused while the revert isn't armed),
// then waits in `guard` until a new connection from the core confirms the change or the revert puts the rules back.

const LIBRARY = loadText();

function loadText(): string {
  // Bundled as text through Vite's `?raw`, like the deploy runner's stage.sh.
  const files = import.meta.glob<string>('./apply.sh', { eager: true, query: '?raw', import: 'default' });
  const text = files['./apply.sh'];
  if (text === undefined) throw new Error('./apply.sh is missing from the bundle');
  return text;
}

/** The server lock (§2 choice 5, Q14), in a folder /run empties at boot. */
export const SERVER_LOCK_DIR = `/run/lock/${brand.executableName}-server`;
/** The job's own watchdog (`apt-get` can be slow); the core follows it for a little longer. */
export const JOB_TIMEOUT_SECONDS = 30 * 60;

const MARKER = /^[0-9a-f]{32}$/;
const PLAIN_PATH = /^(?:\/[A-Za-z0-9._-]+)+$/;
/**
 * The programs a change set may run (review of #284): the tools the areas drive, by name on root's PATH. Never a shell
 * or `env`; apt and dpkg run only from the packages operation, as apply.sh shapes them.
 */
const PROGRAMS: ReadonlySet<string> = new Set([
  'nginx',
  'supervisorctl',
  'systemctl',
  'ln',
  'rm',
  'install',
  'certbot',
  'ufw',
  'update-alternatives',
]);
const PHP_FPM = /^php-fpm(?:\d{1,2}\.\d{1,2})?$/;
/** Managed files are root's, readable by all; the renewal hook is a script, 0755 (§3.4). */
const MODES: ReadonlySet<string> = new Set(['0644', '0755']);
const SITE_AVAILABLE = /^\/etc\/nginx\/sites-available\/[A-Za-z0-9_-]{1,120}\.conf$/;
const SITE_ENABLED = /^\/etc\/nginx\/sites-enabled\/[A-Za-z0-9_-]{1,120}\.conf$/;
const SHA256 = /^[0-9a-f]{64}$/;

/** A firewall change set's guard, as its job arms it (§3.5; areas/firewall.ts plans it). */
export interface JobGuard {
  /** SHA-256 of /etc/ufw/user.rules and user6.rules as planned: the job refuses `changedSincePlan` otherwise. */
  hashes: { v4: string; v6: string };
  /** How long after arming the timed revert puts the rules back, unless a new connection confirmed the change. */
  seconds: number;
}

export interface JobScriptInput {
  jobId: string;
  marker: string;
  /** The job's files in its run folder (jobFiles). */
  files: DetachedFiles;
  lockDir: string;
  /** Who applies it, as the lock's owner names them (deployer()). */
  by: string;
  privilege: RootPrivilege;
  operations: readonly ServerOperation[];
  /** A firewall change set's guard: required with ufw argv, refused without. */
  guard?: JobGuard;
}

export type Phase = 'packages' | 'before' | 'files' | 'validate' | 'reload' | 'after';
const PHASES: readonly Phase[] = ['packages', 'before', 'files', 'validate', 'reload', 'after'];

/** The link a `link` command makes or removes: `ln -sfn -- <site file> <link>` or `rm -f -- <link>`. */
function linkOf(argv: readonly string[]): { link: string; target: string | null } {
  const [program, flags, dashes, first, second, ...rest] = argv;
  const link = program === 'ln' ? second : first;
  const shaped =
    rest.length === 0 &&
    dashes === '--' &&
    ((program === 'ln' &&
      flags === '-sfn' &&
      SITE_AVAILABLE.test(first ?? '') &&
      isManagedPath(first ?? '')) ||
      (program === 'rm' && flags === '-f' && second === undefined));
  if (
    !shaped ||
    link === undefined ||
    !SITE_ENABLED.test(link) ||
    !isManagedPath(link.replace('-enabled/', '-available/'))
  )
    throw new Error('A link command makes or removes one managed site’s link in sites-enabled');
  return { link, target: program === 'ln' ? (first ?? null) : null };
}

function phaseOf(op: ServerOperation, seenFiles: boolean): Phase {
  if (op.kind === 'packages') return 'packages';
  if (op.kind === 'file') return 'files';
  switch (op.why) {
    case 'link':
      return 'files';
    case 'validate':
      return 'validate';
    case 'reload':
      return 'reload';
    default:
      return seenFiles ? 'after' : 'before';
  }
}

/** Each operation's phase, checked: in PHASES' order, commands on one side of the files only. */
function phases(operations: readonly ServerOperation[]): Phase[] {
  const list: Phase[] = [];
  let seenFiles = false;
  for (const op of operations) {
    const phase = phaseOf(op, seenFiles);
    if (phase === 'files' || phase === 'validate' || phase === 'reload') seenFiles = true;
    const last = list.at(-1);
    if (last !== undefined && PHASES.indexOf(phase) < PHASES.indexOf(last))
      throw new Error(`A change set's operations are out of order: ${phase} after ${last}`);
    list.push(phase);
  }
  if (list.includes('before') && list.includes('after'))
    throw new Error(
      'A change set’s commands are out of order: they run before its files or after its reloads, not both',
    );
  if (list.filter((phase) => phase === 'packages').length > 1)
    throw new Error('A change set has one packages operation');
  if (list.includes('files') && list.includes('reload') && !list.includes('validate'))
    throw new Error('A change set that reloads files it wrote must validate them first');
  return list;
}

/**
 * The engine's operations, checked where they meet bash (and when a change set is planned): each valid, files only at
 * managed paths and root's with a managed mode, commands only of allowed programs, links only a managed site's, in
 * order. Answers each operation's phase.
 */
export function checkOperations(operations: readonly ServerOperation[]): Phase[] {
  if (operations.length > SERVER_OPERATIONS_MAX) throw new Error('A change set has too many operations');
  for (const op of operations) {
    ServerOperationSchema.parse(op);
    if (op.kind === 'file') {
      if (!isManagedPath(op.path)) throw new Error(`${op.path} is not a managed path`);
      if (op.owner !== 'root' || op.group !== 'root')
        throw new Error(`${op.path} must be owned by root:root`);
      if (!MODES.has(op.mode)) throw new Error(`${op.path} must have mode 0644 or 0755`);
      if ((op.before === null) !== (op.beforeHash === null))
        throw new Error('A file’s hash goes with its text');
      if (op.after?.includes('\u0000')) throw new Error('A managed file can’t hold NUL');
    } else if (op.kind === 'command') {
      const program = op.argv[0] ?? '';
      if (!PROGRAMS.has(program) && !PHP_FPM.test(program))
        throw new Error(`A change set may not run ${program}: only the programs its areas drive are allowed`);
      if ((program === 'ufw') !== (op.why === 'firewall'))
        throw new Error('ufw runs only as a firewall command, and a firewall command only runs ufw');
      if (op.why === 'link') linkOf(op.argv);
    }
  }
  return phases(operations);
}

function check(input: JobScriptInput): Phase[] {
  if (!MARKER.test(input.marker)) throw new Error('A job marker is 32 hex characters');
  if (!DEPLOY_ID_PATTERN.test(input.jobId)) throw new Error('A job id is one path segment');
  checkRunDir(input.files.runDir);
  if (!input.files.runDir.endsWith(`/${input.jobId}`)) throw new Error('The run folder is another job’s');
  if (!PLAIN_PATH.test(input.lockDir)) throw new Error('The lock folder is a plain absolute path');
  const phaseList = checkOperations(input.operations);
  const ufw = input.operations.filter((op) => op.kind === 'command' && op.why === 'firewall').length;
  const { guard } = input;
  if (guard === undefined) {
    if (ufw > 0) throw new Error('A firewall change set arms its timed revert before any ufw command');
  } else {
    if (ufw === 0) throw new Error('A firewall guard goes with ufw commands');
    if (ufw !== input.operations.length) throw new Error('A firewall change set holds only ufw commands');
    if (!SHA256.test(guard.hashes.v4) || !SHA256.test(guard.hashes.v6))
      throw new Error('A firewall guard names the SHA-256 of ufw’s rule files');
    if (!Number.isInteger(guard.seconds) || guard.seconds < 1 || guard.seconds > 3600)
      throw new Error('A firewall guard’s revert fires within an hour');
  }
  return phaseList;
}

const assign = (name: string, value: string): string => `${name}=${shellQuote(value)}`;
const list = (name: string, values: readonly string[]): string =>
  `${name}=(${values.map((value) => shellQuote(value)).join(' ')})`;
/** An array with each value at its operation's index. */
const indexed = (name: string, entries: ReadonlyArray<[number, string]>): string =>
  `${name}=(${entries.map(([index, value]) => `[${index}]=${shellQuote(value)}`).join(' ')})`;

/** The job's bash script and the steps it runs, in order. Pure: the same input gives the same text. */
export function buildJobScript(input: JobScriptInput): { text: string; steps: ServerJobStepId[] } {
  const phaseList = check(input);
  const { operations } = input;
  const files: Array<[number, Extract<ServerOperation, { kind: 'file' }>]> = [];
  const commands: Array<[number, Extract<ServerOperation, { kind: 'command' }>]> = [];
  operations.forEach((op, index) => {
    if (op.kind === 'file') files.push([index, op]);
    else if (op.kind === 'command') commands.push([index, op]);
  });
  const packages = operations.find((op) => op.kind === 'packages');
  const argv: string[] = [];
  const argvAt: Array<[number, string]> = [];
  for (const [index, op] of commands) {
    argvAt.push([index, String(argv.length)]);
    argv.push(...op.argv);
  }
  const ofPhase = (phase: Phase) =>
    commands.filter(([index]) => phaseList[index] === phase).map(([index]) => String(index));

  const assignments = [
    assign('JOB_ID', input.jobId),
    assign('JOB_MARKER', input.marker),
    assign('JOB_RUN', input.files.runDir),
    assign('JOB_PID', input.files.pid),
    assign('JOB_STATUS', input.files.status),
    assign('JOB_LOCK', input.lockDir),
    assign('JOB_BY_JSON', JSON.stringify(input.by)),
    `JOB_SUDO=${input.privilege === 'sudo' ? 'true' : 'false'}`,
    `JOB_TIMEOUT_SECONDS=${JOB_TIMEOUT_SECONDS}`,
    list(
      'JOB_FILES',
      files.map(([index]) => String(index)),
    ),
    indexed(
      'JOB_PATH',
      files.map(([index, op]) => [index, op.path]),
    ),
    indexed(
      'JOB_BEFORE_HASH',
      files.map(([index, op]) => [index, op.beforeHash ?? '']),
    ),
    indexed(
      'JOB_WRITE',
      files.map(([index, op]) => [index, op.after === null ? '0' : '1']),
    ),
    indexed(
      'JOB_AFTER',
      files.map(([index, op]) => [index, op.after ?? '']),
    ),
    indexed(
      'JOB_OWNER',
      files.map(([index, op]) => [index, op.owner]),
    ),
    indexed(
      'JOB_GROUP',
      files.map(([index, op]) => [index, op.group]),
    ),
    indexed(
      'JOB_MODE',
      files.map(([index, op]) => [index, op.mode]),
    ),
    list('JOB_ARGV', argv),
    indexed('JOB_ARGV_AT', argvAt),
    indexed(
      'JOB_ARGC',
      commands.map(([index, op]) => [index, String(op.argv.length)]),
    ),
    indexed(
      'JOB_CMD_SUDO',
      commands.map(([index, op]) => [index, op.sudo ? '1' : '0']),
    ),
    indexed(
      'JOB_LINK',
      commands.flatMap(([index, op]) =>
        op.why === 'link' ? [[index, linkOf(op.argv).link] as [number, string]] : [],
      ),
    ),
    list('JOB_VALIDATE', ofPhase('validate')),
    list('JOB_RELOAD', ofPhase('reload')),
    list('JOB_INSTALL', packages?.install ?? []),
    list('JOB_REMOVE', packages?.remove ?? []),
    list('JOB_SOURCES', packages?.sources ?? []),
    ...(input.guard === undefined
      ? []
      : [
          list('JOB_UFW_HASH', [input.guard.hashes.v4, input.guard.hashes.v6]),
          `JOB_GUARD_SECONDS=${input.guard.seconds}`,
        ]),
  ];

  const steps: ServerJobStepId[] = ['lock'];
  const body: string[] = ['job_lock'];
  if (input.guard !== undefined) {
    steps.push('verify', 'commands', 'guard', 'unlock');
    body.push(
      'job_fw_verify',
      'job_begin commands',
      'job_fw_arm',
      ...commands.map(([index]) => `job_fw_command ${index}`),
      'job_end commands',
      'job_fw_guard',
    );
    return { text: jobText(input.jobId, assignments, body), steps };
  }
  if (files.length > 0) {
    steps.push('verify');
    body.push('job_verify');
  }
  const run = (step: ServerJobStepId, phase: Phase, begin = `job_begin ${step}`) => {
    const indexes = phaseList.flatMap((p, index) => (p === phase ? [index] : []));
    if (indexes.length === 0) return;
    steps.push(step);
    body.push(begin);
    for (const index of indexes) {
      const op = operations[index] as ServerOperation;
      body.push(
        op.kind === 'file'
          ? `job_file ${index}`
          : op.kind === 'command' && op.why === 'link'
            ? `job_link ${index}`
            : `job_command ${index}`,
      );
    }
    body.push(`job_end ${step}`);
  };
  if (packages !== undefined) {
    steps.push('packages');
    body.push('job_packages');
  }
  run('commands', 'before');
  run('files', 'files', 'job_files_begin');
  run('validate', 'validate');
  run('reload', 'reload', 'job_reload_begin');
  run('commands', 'after');
  steps.push('unlock');
  return { text: jobText(input.jobId, assignments, body), steps };
}

const jobText = (jobId: string, assignments: readonly string[], body: readonly string[]): string =>
  [
    '#!/usr/bin/env bash',
    `# job ${jobId}: server changes written by the deploy applet, run detached on this server.`,
    ...assignments,
    LIBRARY.trimEnd(),
    ...body,
    'JOB_DONE=true',
    '',
  ].join('\n');

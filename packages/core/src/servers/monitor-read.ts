import { MonitorAccessSourceSchema, type MonitorAccessSource } from '@suite/contracts';

import { shellQuote } from '#core/util/shell-quote';
import { RULES_MAX_BYTES } from './firewall-read';
import { ADMIN_GROUPS } from './probe';
import { MONITOR_READ } from './root-reads';

// The monitor login's read helper (monitor applet design §4.2 and §4.8, MON-29; D25), shared by the applet that
// installs it ({applet.deploy}'s `monitorAccess` area) and the one that runs it ({applet.monitor}'s root reads), so
// neither imports the other. The helper is monitor-read.sh after the values below; the sudoers file allows it alone,
// and the sources file lists the root-only logs it may read. Root's own argv for the same reads, which a login with
// passwordless sudo runs directly, are here too: the helper runs exactly these.

export { MONITOR_READ, type RootReads } from './root-reads';

/** Supervisor's programs, Docker's containers, needrestart and Livepatch, as root (§4.4). */
export const SUPERVISOR_ARGV = ['supervisorctl', 'status'];
export const DOCKER_FORMAT = '{{.Names}}\t{{.Image}}\t{{.State}}\t{{.Status}}';
export const DOCKER_ARGV = ['docker', 'ps', '-a', '--no-trunc', '--format', DOCKER_FORMAT];
export const NEEDRESTART_ARGV = ['needrestart', '-b'];

// needrestart below 3.8 runs the interpreters of the processes it scans with environment those processes control
// (CVE-2024-48990, -48991, -48992, -11003): run as root, it gives a local user (the app's) root. Upstream fixed it in
// 3.8, and each distro patched its own build (Ubuntu's USN-7117-1, Debian's DSA-5815-1 and DLA-3957-1). The monitor
// applet asks for it only at one of these (remote/needrestart.ts), and the helper checks again before it runs it, so
// the monitor login can't turn it against root either.
export const NEEDRESTART_FIXED = '3.8';
/** The first patched build of each release that shipped an older needrestart, by os-release `ID:VERSION_ID`. */
export const NEEDRESTART_PATCHED: Readonly<Record<string, string>> = {
  'ubuntu:24.10': '3.6-8ubuntu4.2',
  'ubuntu:24.04': '3.6-7ubuntu4.3',
  'ubuntu:22.04': '3.5-5ubuntu2.2',
  'ubuntu:20.04': '3.4-6ubuntu0.1+esm1',
  'debian:12': '3.6-4+deb12u2',
  'debian:11': '3.5-4+deb11u4',
};
export const LIVEPATCH_ARGV = ['canonical-livepatch', 'status', '--format', 'json'];

/** At most this many ids one `stat` takes, and bytes one `log` reads. */
export const MONITOR_READ_IDS_MAX = 64;
export const MONITOR_READ_LOG_MAX = 4 * 1024 * 1024;
/** What every other subcommand prints, at most. */
const OUTPUT_MAX = 1024 * 1024;
const ADMINS_MAX = 64;
const SECONDS = 10;

const LIBRARY = loadText();

function loadText(): string {
  // Bundled as text through Vite's `?raw`, like the monitor applet's monitor.sh.
  const files = import.meta.glob<string>('./monitor-read.sh', {
    eager: true,
    query: '?raw',
    import: 'default',
  });
  const text = files['./monitor-read.sh'];
  if (text === undefined) throw new Error('./monitor-read.sh is missing from the bundle');
  return text;
}

const array = (name: string, values: readonly (string | number)[]): string =>
  `${name}=(${values.map((value) => shellQuote(String(value))).join(' ')})`;

/**
 * The helper's text: `#!/bin/bash -p` first, so sudo can run it (the managed header goes after that line), then the
 * core's values, then the static library.
 */
export function helperBody(): string {
  return [
    '#!/bin/bash -p',
    `MONITOR_READ_SOURCES=${shellQuote(MONITOR_READ.sources)}`,
    `MONITOR_READ_SECONDS=${SECONDS}`,
    `MONITOR_READ_OUTPUT_MAX=${OUTPUT_MAX}`,
    `MONITOR_READ_RULES_MAX=${RULES_MAX_BYTES}`,
    `MONITOR_READ_ADMINS_MAX=${ADMINS_MAX}`,
    `MONITOR_READ_IDS_MAX=${MONITOR_READ_IDS_MAX}`,
    `MONITOR_READ_LOG_MAX=${MONITOR_READ_LOG_MAX}`,
    array('MONITOR_READ_ADMIN_GROUPS', [...ADMIN_GROUPS]),
    array('MONITOR_READ_SUPERVISOR', SUPERVISOR_ARGV),
    array('MONITOR_READ_DOCKER', DOCKER_ARGV),
    array('MONITOR_READ_NEEDRESTART', NEEDRESTART_ARGV),
    `MONITOR_READ_NEEDRESTART_FIXED=${shellQuote(NEEDRESTART_FIXED)}`,
    array(
      'MONITOR_READ_NEEDRESTART_PATCHED',
      Object.entries(NEEDRESTART_PATCHED).map(([os, version]) => `${os}=${version}`),
    ),
    array('MONITOR_READ_LIVEPATCH', LIVEPATCH_ARGV),
    LIBRARY,
  ].join('\n');
}

const UNIX_NAME = /^[a-z_][a-z0-9_-]{0,31}$/;
const PLAIN_PATH = /^\/[A-Za-z0-9._/-]{1,255}$/;

/** The sudoers file's one line: the login may run the helper as root, without a password, and nothing else. */
export function sudoersBody(): string {
  if (!UNIX_NAME.test(MONITOR_READ.user) || !PLAIN_PATH.test(MONITOR_READ.helper))
    throw new Error('The monitor login’s sudoers line takes a plain user name and path only');
  return `${MONITOR_READ.user} ALL=(root) NOPASSWD: ${MONITOR_READ.helper}\n`;
}

/** The sources file: `<id> TAB <path>` a line, each checked as the contract checks it. */
export function sourcesBody(sources: readonly MonitorAccessSource[]): string {
  return sources
    .map((source) => {
      const { id, path } = MonitorAccessSourceSchema.parse(source);
      return `${id}\t${path}\n`;
    })
    .join('');
}

/** The sources a sources file lists: its header and any line that isn't one are left out. */
export function parseSources(text: string): MonitorAccessSource[] {
  return text.split('\n').flatMap((line) => {
    const [id = '', path = '', ...rest] = line.split('\t');
    const parsed = MonitorAccessSourceSchema.safeParse({ id, path });
    return rest.length === 0 && parsed.success ? [parsed.data] : [];
  });
}

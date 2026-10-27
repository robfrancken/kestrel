import { randomBytes } from 'node:crypto';

import {
  SERVER_SERVICE_IDS,
  ServerProbeSchema,
  suiteError,
  type ServerPhp,
  type ServerPrivilege,
  type ServerProbe,
  type ServerService,
  type ServerServiceId,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import { shellQuote } from '#core/util/shell-quote';

// The read-only probe of a Server (deploy Phase 2 plan §2 choice 10, §3.3; shared core, so later workflows reuse it).
// One bash script reports the OS, uptime, load, memory and disk, the SSH user's uid and home, whether `sudo -n` works
// (it runs only `true`, never asks for a password and never reads stdin), the PHP versions and their FPM, the
// services the Server page installs, and the tools the change sets drive. It inserts nothing but a random marker, as
// an assignment; every line is `\x1e<marker>\x1f<key>\x1f<field>…`, each field stripped of control characters and cut
// on the server, and cut again here: it is the server's own output. A line with another marker (a login banner, a
// profile's echo) is never read. Commands that can hang (sudo's host lookup, systemd, a tool's start-up) run under
// `timeout`, and the whole probe has a deadline and stops when its caller cancels (review of #273).
//
// `sudo -n true` tells passwordless sudo from the rest. Its "a password is required" also comes for a user sudo
// doesn't know at all, so `sudoPassword` needs the user in an admin group (sudo, admin, wheel) too; anything else is
// `none`. A NOPASSWD rule that allows only `true` still reads as `sudo`: the change sets' own sudo commands then fail.

/** The script's first line, so tests can tell it apart. */
export const PROBE_HEADER = '# server probe (read-only)';
/** How long the whole probe may take. */
export const PROBE_TIMEOUT_MS = 30_000;
/** How long one command that can hang may take on the server. */
const COMMAND_TIMEOUT_SECONDS = 5;

/** The longest field the server sends; the parse cuts each to the contract's own limits. */
const FIELD_MAX_BYTES = 512;
const PHP_MAX = 16;
const PHP_VERSION = /^\d{1,2}\.\d{1,2}$/;

/** Each service's Debian package and systemd unit. */
const SERVICES: Record<ServerServiceId, { pkg: string; unit: string }> = {
  mysql: { pkg: 'mysql-server', unit: 'mysql' },
  mariadb: { pkg: 'mariadb-server', unit: 'mariadb' },
  postgresql: { pkg: 'postgresql', unit: 'postgresql' },
  redis: { pkg: 'redis-server', unit: 'redis-server' },
};

/** Each tool's command and how it prints its version (nginx prints it to stderr). */
const TOOLS = {
  nginx: ['nginx', '-v'],
  supervisor: ['supervisord', '--version'],
  certbot: ['certbot', '--version'],
  ufw: ['ufw', '--version'],
} as const;
type ToolId = keyof typeof TOOLS;

/** The read-only probe script. `marker` is 32 hex characters; it is the only value the script inserts. */
export function probeScript(marker: string): string {
  const services = SERVER_SERVICE_IDS.map((id) => {
    const { pkg, unit } = SERVICES[id];
    return `svc ${shellQuote(id)} ${shellQuote(pkg)} ${shellQuote(unit)}`;
  });
  const tools = (Object.keys(TOOLS) as ToolId[]).map(
    (id) => `tool ${[id, ...TOOLS[id]].map((word) => shellQuote(word)).join(' ')}`,
  );
  return [
    PROBE_HEADER,
    `K=${shellQuote(marker)}`,
    // sshd's PATH leaves out the sbin folders on Debian, where nginx, ufw and php-fpm live.
    'PATH="$PATH:/usr/local/sbin:/usr/sbin:/sbin"',
    'shopt -s nullglob',
    `say() { local IFS=$'\\037'; printf '\\036%s\\037%s\\n' "$K" "$*"; }`,
    // One line of a command's output: control characters gone (so no field can frame another), cut on the server.
    `first() { head -c ${FIELD_MAX_BYTES} | head -n 1 | tr -d '\\000-\\037\\177'; }`,
    // t <command…>: a command that can hang, cut off after a few seconds where coreutils' timeout is there.
    `t() { if command -v timeout >/dev/null 2>&1; then timeout ${COMMAND_TIMEOUT_SECONDS} "$@"; else "$@"; fi; }`,
    'o=/etc/os-release',
    `os() { say "os.$1" "$(sed -n "s/^$2=//p" "$o" 2>/dev/null | first)"; }`,
    'if [ -r "$o" ]; then os id ID; os version VERSION_ID; os pretty PRETTY_NAME; fi',
    `say uptime "$(cut -d' ' -f1 /proc/uptime 2>/dev/null | first)"`,
    `say load "$(cut -d' ' -f1-3 /proc/loadavg 2>/dev/null | first)"`,
    `say memory "$(awk '/^MemTotal:/{t=$2} /^MemAvailable:/{a=$2} END{print t" "a}' /proc/meminfo 2>/dev/null | first)"`,
    `say disk "$(df -Pk / 2>/dev/null | awk 'NR==2{print $2" "$4}' | first)"`,
    'say uid "$(id -u | first)"',
    `say home "$(printf '%s' "$HOME" | first)"`,
    'say groups "$(id -nG | first)"',
    'if command -v sudo >/dev/null 2>&1; then',
    '  m=$(t sudo -n true 2>&1 </dev/null); c=$?',
    `  say sudo.exit "$c"; say sudo.message "$(printf '%s' "$m" | first)"`,
    'fi',
    'for d in /etc/php/*/; do v=$(basename -- "$d"); [[ "$v" =~ ^[0-9]{1,2}\\.[0-9]{1,2}$ ]] || continue',
    '  if [ -x "/usr/sbin/php-fpm$v" ]; then f=$(t systemctl is-active "php$v-fpm" 2>/dev/null | first); else f=missing; fi',
    '  say php "$v" "$f"',
    'done',
    `say php.cli "$(p=$(command -v php 2>/dev/null) && readlink -f -- "$p" | first)"`,
    // svc <id> <package> <unit>: the package's status and version, and whether its unit is active.
    `svc() { say service "$1" "$(dpkg-query -W -f='\${Status}' "$2" 2>/dev/null | first)"` +
      ` "$(t systemctl is-active "$3" 2>/dev/null | first)" "$(dpkg-query -W -f='\${Version}' "$2" 2>/dev/null | first)"; }`,
    ...services,
    // tool <id> <command> <argument>: the first line it prints about its version.
    `tool() { if command -v "$2" >/dev/null 2>&1; then say tool "$1" "$(t "$2" "$3" 2>&1 </dev/null | first)"; fi; }`,
    ...tools,
    'true',
  ].join('\n');
}

/** Text cut to `max` characters, with any control character the server let through removed. */
// eslint-disable-next-line no-control-regex
const clean = (text: string, max: number): string => text.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, max);

/** os-release values may be quoted. */
export const unquote = (text: string): string => text.replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');

/** A whole or decimal number, or 0 when it isn't one; whole numbers floor. */
function number(text: string | undefined, whole = true): number {
  if (text === undefined || !/^\d{1,15}(?:\.\d{1,6})?$/.test(text)) return 0;
  return whole ? Math.floor(Number(text)) : Number(text);
}

/** The first `\d+(.\d+)+` in a tool's version line, else the line itself. */
const version = (line: string): string => clean(/\d+(?:\.\d+)+/.exec(line)?.[0] ?? line, 64);

/** The groups whose members Ubuntu, Debian and others let use sudo with their password. */
export const ADMIN_GROUPS: ReadonlySet<string> = new Set(['sudo', 'admin', 'wheel']);

function privilegeOf(
  uid: string | undefined,
  groups: string,
  sudoExit: string | undefined,
  message: string,
): ServerPrivilege {
  if (uid === '0') return 'root';
  if (sudoExit === undefined) return 'none';
  if (sudoExit === '0') return 'sudo';
  const admin = groups.split(' ').some((group) => ADMIN_GROUPS.has(group));
  return admin && /password is required/i.test(message) ? 'sudoPassword' : 'none';
}

/** The probe's output as a ServerProbe. TOOL_FAILED when the SSH user's home isn't a plain absolute path. */
export function parseProbe(output: string, marker: string, at: Date): ServerProbe {
  const prefix = `\u001e${marker}\u001f`;
  const single = new Map<string, string[]>();
  const php: string[][] = [];
  const services = new Map<string, string[]>();
  const tools = new Map<string, string>();
  for (const line of output.split('\n')) {
    if (!line.startsWith(prefix)) continue;
    const [key = '', ...fields] = line.slice(prefix.length).split('\u001f');
    if (key === 'php') php.push(fields);
    else if (key === 'service') {
      const [id = '', ...rest] = fields;
      if (!services.has(id)) services.set(id, rest);
    } else if (key === 'tool') {
      const [id = '', text = ''] = fields;
      if (!tools.has(id)) tools.set(id, text);
    } else if (!single.has(key)) single.set(key, fields);
  }
  const field = (key: string): string | undefined => single.get(key)?.[0];

  const home = field('home') ?? '';
  if (!ServerProbeSchema.shape.home.safeParse(home).success)
    throw suiteError('TOOL_FAILED', 'The SSH user’s home folder isn’t a plain absolute path.');

  const id = field('os.id');
  const os =
    id === undefined || id === ''
      ? null
      : {
          id: clean(unquote(id), 64),
          version: clean(unquote(field('os.version') ?? ''), 64),
          pretty: clean(unquote(field('os.pretty') ?? ''), 256),
        };
  const [load1, load5, load15] = (field('load') ?? '').split(' ');
  const [memTotal, memAvailable] = (field('memory') ?? '').split(' ');
  const [diskTotal, diskFree] = (field('disk') ?? '').split(' ');
  const cli = /\/php(\d{1,2}\.\d{1,2})$/.exec(field('php.cli') ?? '')?.[1] ?? null;

  const phpVersions: ServerPhp[] = [];
  for (const [v = '', fpm = ''] of php) {
    if (!PHP_VERSION.test(v) || phpVersions.some((p) => p.version === v)) continue;
    phpVersions.push({
      version: v,
      fpm: fpm === 'missing' ? 'missing' : fpm === 'active' ? 'active' : 'inactive',
      cliDefault: v === cli,
    });
  }

  return {
    os,
    // Ubuntu's LTS releases {applet.deploy} manages (26.04 since deploy Phase 3, plan §1.2 item 14), and Debian 12.
    supported:
      os !== null &&
      ((os.id === 'ubuntu' && (os.version === '24.04' || os.version === '26.04')) ||
        (os.id === 'debian' && os.version === '12')),
    uptimeSeconds: number(field('uptime')),
    load: [number(load1, false), number(load5, false), number(load15, false)],
    memory: { totalKb: number(memTotal), availableKb: number(memAvailable) },
    disk: { totalKb: number(diskTotal), freeKb: number(diskFree) },
    privilege: privilegeOf(
      field('uid'),
      field('groups') ?? '',
      field('sudo.exit'),
      field('sudo.message') ?? '',
    ),
    home,
    php: phpVersions.slice(0, PHP_MAX),
    services: SERVER_SERVICE_IDS.map((serviceId): ServerService => {
      const [status = '', active = '', installedVersion = ''] = services.get(serviceId) ?? [];
      const installed = status === 'install ok installed';
      return {
        id: serviceId,
        installed,
        active: installed && active === 'active',
        version: installed && installedVersion !== '' ? clean(installedVersion, 64) : null,
      };
    }),
    tools: {
      nginx: tools.has('nginx') ? version(tools.get('nginx') ?? '') : null,
      supervisor: tools.has('supervisor') ? version(tools.get('supervisor') ?? '') : null,
      certbot: tools.has('certbot') ? version(tools.get('certbot') ?? '') : null,
      ufw: tools.has('ufw') ? version(tools.get('ufw') ?? '') : null,
    },
    probedAt: at.toISOString(),
  };
}

/**
 * Probes the Server over `session`: TOOL_FAILED (never the server's stderr) when the script fails, TIMEOUT past
 * PROBE_TIMEOUT_MS, CANCELLED when `signal` aborts.
 */
export async function probeServer(session: SshSession, signal?: AbortSignal): Promise<ServerProbe> {
  const marker = randomBytes(16).toString('hex');
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), PROBE_TIMEOUT_MS);
  const stop = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
  try {
    const result = await session.exec(`bash -c ${shellQuote(probeScript(marker))}`, {
      maxOutputBytes: 256 * 1024,
      signal: stop,
    });
    if (result.code !== 0)
      throw suiteError('TOOL_FAILED', `Could not probe the server (exit ${result.code ?? 'signal'}).`);
    return parseProbe(result.stdout, marker, new Date());
  } catch (error) {
    if (signal?.aborted) throw suiteError('CANCELLED', 'The probe was cancelled.');
    if (deadline.signal.aborted)
      throw suiteError('TIMEOUT', `The server didn’t answer the probe within ${PROBE_TIMEOUT_MS / 1000} s.`, {
        retryable: true,
      });
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

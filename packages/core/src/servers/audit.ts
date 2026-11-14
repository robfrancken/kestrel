import { randomBytes } from 'node:crypto';

import {
  AUDIT_PORTS_MAX,
  AUDIT_SUDO_USERS_MAX,
  ServerAuditSudoUserSchema,
  type ServerAuditPort,
  type ServerAuditSudoUser,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import { shellQuote } from '#core/util/shell-quote';
import { ADMIN_GROUPS } from './probe';
import { runRead } from './read';
import { MONITOR_READ, type RootReads } from './root-reads';

// The read-only security audit's script (deploy Phase 4 plan §3.3, §2 choice 6; DEPLOY-40), beside the probe, which
// stays fast and sudo-free. One bash script reads sshd's effective settings (`sshd -T`), whether unattended upgrades
// are installed and switched on, who is in an admin group and whether sudo asks them anything, the listening sockets,
// a pending reboot, fail2ban, how many security updates wait (`apt-get -s`, a simulation), and how many iptables or
// nftables rules neither ufw nor fail2ban made. ufw's own state is the firewall area's reader's.
//
// It changes nothing, and inserts nothing but a random marker. What needs root runs as `sudo -n -- <argv>` (or as it
// is for root), one fixed command at a time, never a shell, or for the monitor applet's own login through its read
// helper (servers/monitor-read.ts: `sshd`, `admins`, `firewall`, `ports`); without root those reads are left out
// and the caller reports them in `needsSudo`. Commands that can hang run under `timeout`, the whole read has a deadline,
// and its output is capped at 64 KiB: each line is framed with the marker, each field stripped of control characters
// and cut on the server, then checked here against its format, and anything else is dropped. It is the Server's own
// output: what reaches a window is counts, names and port numbers, never prose.

/** The script's first line, so tests can tell it apart. */
export const AUDIT_HEADER = '# server audit (read-only)';
/** All the output the audit reads. */
export const AUDIT_OUTPUT_MAX_BYTES = 64 * 1024;
/** How long the whole audit may take (the update simulation can be slow). */
export const AUDIT_TIMEOUT_MS = 90_000;

/** How the root reads run; null reads nothing that needs root. */
export type AuditRoot = RootReads | null;

export interface AuditOptions {
  /**
   * Counts the security updates waiting with apt-get's simulation, the slow read (true by default). {applet.monitor}
   * reads its updates on their own (monitor applet design §4.4), so its hardening read leaves it out.
   */
  updates?: boolean;
}

/** sshd's effective settings, as `sshd -T` prints them. */
export interface AuditSshd {
  passwordAuthentication: boolean;
  kbdInteractiveAuthentication: boolean;
  usePam: boolean;
  /** null when sshd printed none of the values it takes. */
  permitRootLogin: (typeof PERMIT_ROOT_LOGIN)[number] | null;
  ports: number[];
}

/** What the script read. null: unread (it needed root, or the tool isn't there). */
export interface AuditRead {
  sshd: AuditSshd | null;
  /** unattended-upgrades installed, and both of apt's periodic switches on. */
  unattendedUpgrades: boolean;
  sudoUsers: ServerAuditSudoUser[];
  ports: ServerAuditPort[];
  rebootRequired: boolean;
  fail2ban: boolean;
  securityUpdates: number | null;
  /** iptables and nftables rules neither ufw nor fail2ban made. */
  foreignRules: number | null;
}

const MARKER = /^[0-9a-f]{32}$/;
const FIELD_MAX_BYTES = 256;
const SUDO_LINES = 64;
const COMMAND_SECONDS = 10;
const UPDATES_SECONDS = 60;
const SSHD_KEYWORDS = [
  'passwordauthentication',
  'kbdinteractiveauthentication',
  'usepam',
  'permitrootlogin',
  'port',
] as const;
const PERMIT_ROOT_LOGIN = [
  'yes',
  'no',
  'prohibit-password',
  'without-password',
  'forced-commands-only',
] as const;
const PERIODIC = ['APT::Periodic::Update-Package-Lists', 'APT::Periodic::Unattended-Upgrade'] as const;

/** iptables-save's rules that neither ufw nor fail2ban made: their chains and jumps carry their names. */
const IPTABLES_FOREIGN =
  '$1=="-A" { j=""; for (i=3; i<NF; i++) if ($i=="-j" || $i=="-g") j=$(i+1); ' +
  'if ($2 !~ /^(ufw6?|f2b)-/ && j !~ /^(ufw6?|f2b)-/) n++ } END { print n+0 }';
/**
 * The rules in nft's tables that neither iptables-nft (ufw's backend) nor fail2ban made: the lines inside a chain,
 * but its hook and policy line and its comment. A table with no rule (Debian's default `inet filter`) counts for
 * nothing, and a set's elements are no rules (security review of #402).
 */
const NFT_FOREIGN =
  '$1=="table" { f = !((($2=="ip" || $2=="ip6") && $3 ~ /^(filter|nat|mangle|raw|security)$/) || $3 ~ /^f2b-/); ' +
  'c = 0; next } ' +
  '$1=="chain" { c = 1; next } ' +
  'c && $1=="}" { c = 0; next } ' +
  'c && f && NF > 0 && $1 != "type" && $1 != "policy" && $1 != "comment" && $1 != "devices" { n++ } ' +
  'END { print n+0 }';

const ROOT = {
  sudo: 'r() { sudo -n -- "$@" </dev/null; }',
  root: 'r() { "$@" </dev/null; }',
  helper: `r() { return 1; }; h() { sudo -n -- ${shellQuote(MONITOR_READ.helper)} "$@" </dev/null; }`,
  none: 'r() { return 1; }',
};

/** Each of sshd -T's lines whose keyword the audit reads, framed. */
const SSHD_LINES = `while read -r k v; do case "$k" in ${SSHD_KEYWORDS.join('|')}) say sshd "$k" "$(printf '%s' "$v" | first)" ;; esac; done`;

/** The read-only script. `marker` is 32 hex characters; it is the only value the script inserts. */
export function auditScript(marker: string, root: AuditRoot, { updates = true }: AuditOptions = {}): string {
  if (!MARKER.test(marker)) throw new Error('A marker is 32 hex characters');
  const groups = [...ADMIN_GROUPS].map((group) => shellQuote(group)).join(' ');
  return [
    AUDIT_HEADER,
    `K=${shellQuote(marker)}`,
    'export LC_ALL=C',
    // sshd's PATH leaves out the sbin folders on Debian, where sshd, ss, nft and iptables-save live.
    'PATH="$PATH:/usr/local/sbin:/usr/sbin:/sbin"',
    `say() { local IFS=$'\\037'; printf '\\036%s\\037%s\\n' "$K" "$*"; }`,
    `first() { head -c ${FIELD_MAX_BYTES} | head -n 1 | tr -d '\\000-\\037\\177'; }`,
    // t <seconds> <command…>: a command that can hang, cut off where coreutils' timeout is there; rt the same as root.
    'tm() { command -v timeout >/dev/null 2>&1; }',
    't() { local s=$1; shift; if tm; then timeout "$s" "$@"; else "$@"; fi; }',
    ROOT[root ?? 'none'],
    'rt() { local s=$1; shift; if tm; then r timeout "$s" "$@"; else r "$@"; fi; }',
    // sshd's effective settings: `sshd -T` reads its host keys, so only root can run it.
    root === 'helper'
      ? `s=$(h sshd 2>/dev/null); if [ -n "$s" ]; then say sshd.read yes; printf '%s\\n' "$s" | ${SSHD_LINES}; fi`
      : `if s=$(rt ${COMMAND_SECONDS} sshd -T 2>/dev/null); then say sshd.read yes; printf '%s\\n' "$s" | ${SSHD_LINES}; fi`,
    `say uu "$(dpkg-query -W -f='\${Status}' -- unattended-upgrades 2>/dev/null | first)"`,
    `t ${COMMAND_SECONDS} apt-config dump 2>/dev/null | grep -E ${shellQuote(`^(${PERIODIC.join('|')}) `)} | head -n 8 | ` +
      `while read -r k v; do say periodic "$k" "$(printf '%s' "$v" | first)"; done`,
    // The admin groups' members, each a plain name; as root, whether sudo asks them for a password (NOPASSWD in what
    // `sudo -l -U` lists, as provisioning's facts read it).
    "n='^[a-z_][a-z0-9_-]{0,31}[$]?$'",
    root === 'helper'
      ? `h admins 2>/dev/null | head -n ${SUDO_LINES} | while IFS=$'\\t' read -r u p; do [[ $u =~ $n ]] || continue; ` +
        `case "$p" in yes|no) ;; *) p='' ;; esac; say sudo "$u" "$p"; done`
      : `for g in ${groups}; do getent group -- "$g" 2>/dev/null | cut -d: -f4 | tr ',' '\\n'; done | sort -u | ` +
        `head -n ${SUDO_LINES} | while IFS= read -r u; do [[ $u =~ $n ]] || continue; ` +
        `p=''; if l=$(rt ${COMMAND_SECONDS} sudo -n -l -U "$u" 2>/dev/null); then case "$l" in *NOPASSWD*) p=yes ;; *) p=no ;; esac; fi; ` +
        'say sudo "$u" "$p"; done',
    'if [ -e /var/run/reboot-required ]; then say reboot yes; fi',
    `say fail2ban "$(t ${COMMAND_SECONDS} systemctl is-active fail2ban 2>/dev/null | first)"`,
    // A simulation: apt-get -s installs nothing and needs no root, and writes no package cache, even as root (review
    // of #402). Only the count crosses.
    ...(updates
      ? [
          `if u=$(t ${UPDATES_SECONDS} apt-get -s -o Dir::Cache::pkgcache= -o Dir::Cache::srcpkgcache= ` +
            `-o Debug::NoLocking=1 dist-upgrade 2>/dev/null </dev/null); then ` +
            `say updates "$(printf '%s\\n' "$u" | grep -c '^Inst .*-security' | first)"; fi`,
        ]
      : []),
    // Rules {applet.deploy} doesn't manage, counted on the Server: only the counts cross.
    "f=0; c=''",
    // The helper's `firewall` prints each tool's output that ran, as base64 after `saved <tool>`.
    ...(root === 'helper'
      ? [
          `while IFS=$'\\t' read -r k x d; do [ "$k" = saved ] || continue; s=$(printf '%s' "$d" | base64 -d 2>/dev/null); c=yes; ` +
            `case "$x" in nft) a=${shellQuote(NFT_FOREIGN)} ;; *) a=${shellQuote(IPTABLES_FOREIGN)} ;; esac; ` +
            `f=$((f + $(printf '%s\\n' "$s" | awk "$a"))); done < <(h firewall 2>/dev/null)`,
        ]
      : [
          `for x in iptables-save ip6tables-save; do if s=$(rt ${COMMAND_SECONDS} "$x" 2>/dev/null); then c=yes; ` +
            `f=$((f + $(printf '%s\\n' "$s" | awk ${shellQuote(IPTABLES_FOREIGN)}))); fi; done`,
          `if s=$(rt ${COMMAND_SECONDS} nft list ruleset 2>/dev/null); then c=yes; ` +
            `f=$((f + $(printf '%s\\n' "$s" | awk ${shellQuote(NFT_FOREIGN)}))); fi`,
        ]),
    'if [ -n "$c" ]; then say foreign "$f"; fi',
    // The listening sockets last, so a cut output loses only some of them; process names need root.
    root === 'helper'
      ? `if s=$(h ports 2>/dev/null) && [ -n "$s" ]; then say ports.root yes; else s=$(t ${COMMAND_SECONDS} ss -Hltnu 2>/dev/null); fi`
      : `if s=$(rt ${COMMAND_SECONDS} ss -Hltnup 2>/dev/null); then say ports.root yes; else s=$(t ${COMMAND_SECONDS} ss -Hltnu 2>/dev/null); fi`,
    `printf '%s\\n' "$s" | head -n ${AUDIT_PORTS_MAX} | while IFS= read -r l; do if [ -n "$l" ]; then say port "$(printf '%s' "$l" | first)"; fi; done`,
    'true',
  ].join('\n');
}

const COUNT = /^\d{1,7}$/;
const PORT = /^\d{1,5}$/;
/** What `ss` prints for a local address: an IPv4 or bracketed IPv6 address, `*`, an interface after `%`. */
const ADDRESS = /^[0-9A-Za-z.:%*[\]_-]{1,64}$/;
const PROCESS = /^[A-Za-z0-9._@:+-]{1,64}$/;
const PUBLIC: ReadonlySet<string> = new Set(['0.0.0.0', '*', '[::]', '::']);
/** An apt setting's value as `apt-config dump` prints it, and the values that switch it off. */
const APT_VALUE = /^"([A-Za-z0-9]{0,16})";$/;
const APT_OFF = /^0*[a-z]?$/;

const count = (text: string | undefined): number | null => (COUNT.test(text ?? '') ? Number(text) : null);

function sshdOf(settings: ReadonlyMap<string, string>, ports: readonly string[]): AuditSshd {
  const root = settings.get('permitrootlogin');
  return {
    passwordAuthentication: settings.get('passwordauthentication') === 'yes',
    kbdInteractiveAuthentication: settings.get('kbdinteractiveauthentication') === 'yes',
    usePam: settings.get('usepam') === 'yes',
    permitRootLogin: PERMIT_ROOT_LOGIN.find((value) => value === root) ?? null,
    ports: ports.filter((port) => PORT.test(port) && Number(port) <= 65_535).map(Number),
  };
}

/** One line of `ss -Hltnu[p]`, or null when it isn't one. */
function portOf(line: string, asRoot: boolean): ServerAuditPort | null {
  const [protocol, , , , local = '', , ...rest] = line.trim().split(/\s+/);
  if (protocol !== 'tcp' && protocol !== 'udp') return null;
  const colon = local.lastIndexOf(':');
  const [address, port] = [local.slice(0, colon), local.slice(colon + 1)];
  if (colon < 1 || !ADDRESS.test(address) || !PORT.test(port) || Number(port) > 65_535) return null;
  const name = asRoot ? /^users:\(\("([^"]*)",/.exec(rest.join(' '))?.[1] : undefined;
  return {
    protocol,
    address,
    port: Number(port),
    process: name !== undefined && PROCESS.test(name) ? name : null,
    public: PUBLIC.has(address.replace(/%.*$/, '')),
  };
}

/** The script's output as an AuditRead: each field checked, the first line of each kind kept, the lists capped. */
export function parseAudit(output: string, marker: string): AuditRead {
  const prefix = `\u001e${marker}\u001f`;
  const single = new Map<string, string[]>();
  const sshd = new Map<string, string>();
  const sshPorts: string[] = [];
  const periodic = new Map<string, string>();
  const sudo = new Map<string, boolean | null>();
  const lines: string[] = [];
  // Every line the script prints ends with a newline: the last piece is empty, or a line the output cap cut short,
  // whose fields could read as others (`0.0.0.0:3306` cut to `0.0.0.0:33`; review of #402).
  for (const line of output.split('\n').slice(0, -1)) {
    if (!line.startsWith(prefix)) continue;
    const [key = '', a = '', b = ''] = line.slice(prefix.length).split('\u001f');
    if (key === 'sshd') {
      if (a === 'port') sshPorts.push(b);
      else if (!sshd.has(a)) sshd.set(a, b);
    } else if (key === 'periodic') {
      if (!periodic.has(a)) periodic.set(a, b);
    } else if (key === 'sudo') {
      if (!sudo.has(a) && ServerAuditSudoUserSchema.shape.name.safeParse(a).success)
        sudo.set(a, b === 'yes' ? true : b === 'no' ? false : null);
    } else if (key === 'port') lines.push(a);
    else if (!single.has(key)) single.set(key, [a, b]);
  }
  const field = (key: string): string | undefined => single.get(key)?.[0];
  const switchedOn = (name: string): boolean => {
    const value = APT_VALUE.exec(periodic.get(name) ?? '')?.[1];
    return value !== undefined && !APT_OFF.test(value);
  };

  const asRoot = field('ports.root') === 'yes';
  const ports = new Map<string, ServerAuditPort>();
  for (const line of lines) {
    const port = portOf(line, asRoot);
    const key = port && `${port.protocol} ${port.address} ${port.port}`;
    if (port && key && !ports.has(key)) ports.set(key, port);
  }

  return {
    sshd: field('sshd.read') === 'yes' ? sshdOf(sshd, sshPorts) : null,
    unattendedUpgrades: field('uu') === 'install ok installed' && PERIODIC.every((name) => switchedOn(name)),
    sudoUsers: [...sudo].slice(0, AUDIT_SUDO_USERS_MAX).map(([name, unprompted]) => ({ name, unprompted })),
    ports: [...ports.values()]
      .sort((a, b) => a.port - b.port || a.protocol.localeCompare(b.protocol))
      .slice(0, AUDIT_PORTS_MAX),
    rebootRequired: field('reboot') === 'yes',
    fail2ban: field('fail2ban') === 'active',
    securityUpdates: count(field('updates')),
    foreignRules: count(field('foreign')),
  };
}

/**
 * Audits the Server over `session`, reading as root with `root`: TOOL_FAILED (never the server's stderr) when the
 * script fails, TIMEOUT past AUDIT_TIMEOUT_MS, CANCELLED when `signal` aborts.
 */
export async function readAudit(
  session: SshSession,
  root: AuditRoot,
  signal?: AbortSignal,
  options: AuditOptions = {},
): Promise<AuditRead> {
  const marker = randomBytes(16).toString('hex');
  const output = await runRead(
    session,
    auditScript(marker, root, options),
    { name: 'audit', timeoutMs: AUDIT_TIMEOUT_MS, maxOutputBytes: AUDIT_OUTPUT_MAX_BYTES },
    signal,
  );
  return parseAudit(output, marker);
}

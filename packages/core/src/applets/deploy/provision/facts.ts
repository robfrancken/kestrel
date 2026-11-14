import { ProvisionTimezoneSchema } from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import { ADMIN_GROUPS } from '#core/servers/probe';
import { shellQuote } from '#core/util/shell-quote';
import type { ProvisionRead, ProvisionUser } from '../changes/areas/provision/module';
import { parseSshConnection } from '#core/servers/addresses';
import { UNIX_NAME } from '../changes/templates';
import type { RootPrivilege } from '../jobs/privilege';
import { framedLines, runRemote, withSignal } from '#core/servers/remote';

// What provisioning reads on a Server besides the probe (deploy Phase 3 plan §3.1, §3.4): one read-only script for
// the modules' checks. It reports systemd and apt, swap, the root filesystem, the clock and whether tzdata has the
// zone asked for, this session's $SSH_CONNECTION, the packages and units the modules name, the users asked for (uid,
// groups, and NOPASSWD in `sudo -l -U`), /var/www's owner, and, as root only, whether sshd's files hold a Match block
// and what `sshd -T -C` gives each login asked for. It inserts nothing but values it checked here, each shellQuote'd
// into an assignment or a call; every line it prints is framed with a random marker, each field stripped of control
// characters and cut on the server, then checked and cut again here: it is the Server's own output.

/** The script's first line, so tests can tell it apart. */
export const PROVISION_FACTS_HEADER = '# provision facts (read-only)';

export interface FactsRequest {
  /** Read as root (sudo -n, or as it is for root); null reads nothing that needs root. */
  root: RootPrivilege | null;
  /** The users to report, when they exist. */
  users: readonly string[];
  /** The logins whose effective sshd settings to report (as root only). */
  sshdLogins: readonly string[];
  /** The zone to look for in /usr/share/zoneinfo. */
  timezone: string | null;
  packages: readonly string[];
  units: readonly string[];
}

const MARKER = /^[0-9a-f]{32}$/;
const PACKAGE = /^[a-z0-9][a-z0-9+.-]{0,63}$/;
const UNIT = /^[A-Za-z0-9_.@-]{1,128}$/;
const FS_TYPE = /^[a-z0-9_.]{1,32}$/;
const NAMES_MAX = 8;
const LIST_MAX = 64;
const FIELD_MAX = 512;
const TIMEOUT_SECONDS = 5;
/** The settings provisioning's sshd checks compare (`sshd -T` prints keywords lowercase). */
const SSHD_KEYWORDS = [
  'passwordauthentication',
  'kbdinteractiveauthentication',
  'permitrootlogin',
  'authorizedkeysfile',
  'allowusers',
  'denyusers',
  'allowgroups',
  'denygroups',
] as const;
/** A login shell: an absolute path of plain characters. */
const SHELL = /^\/[A-Za-z0-9._/+-]{1,255}$/;
/** What `sshd -T` prints for a value: printable ASCII (review of #330). */
const SSHD_VALUE = /^[ -~]{1,512}$/;
const KEYWORDS: ReadonlySet<string> = new Set(SSHD_KEYWORDS);

function names(what: string, values: readonly string[], pattern: RegExp, max: number): readonly string[] {
  if (values.length > max || !values.every((value) => pattern.test(value)))
    throw new Error(`The facts read takes at most ${max} plain ${what}`);
  return values;
}

/** The read-only script. Throws on a value it wasn't built for: the caller checked them already. */
export function factsScript(marker: string, request: FactsRequest): string {
  if (!MARKER.test(marker)) throw new Error('A marker is 32 hex characters');
  if (request.timezone !== null && !ProvisionTimezoneSchema.safeParse(request.timezone).success)
    throw new Error('The facts read takes a plain time zone');
  const call = (fn: string, values: readonly string[]) => values.map((value) => `${fn} ${shellQuote(value)}`);
  const root =
    request.root === null
      ? 'r() { return 1; }'
      : request.root === 'sudo'
        ? 'r() { sudo -n -- "$@"; }'
        : 'r() { "$@"; }';
  return [
    PROVISION_FACTS_HEADER,
    `K=${shellQuote(marker)}; Z=${shellQuote(request.timezone ?? '')}`,
    'PATH="$PATH:/usr/local/sbin:/usr/sbin:/sbin"',
    'shopt -s nullglob',
    `say() { local IFS=$'\\037'; printf '\\036%s\\037%s\\n' "$K" "$*"; }`,
    `first() { head -c ${FIELD_MAX} | head -n 1 | tr -d '\\000-\\037\\177'; }`,
    `t() { if command -v timeout >/dev/null 2>&1; then timeout ${TIMEOUT_SECONDS} "$@"; else "$@"; fi; }`,
    root,
    'if [ -d /run/systemd/system ]; then say systemd yes; fi',
    'if command -v apt-get >/dev/null 2>&1 && command -v dpkg-query >/dev/null 2>&1; then say apt yes; fi',
    `say swap "$(awk '/^SwapTotal:/{print $2}' /proc/meminfo 2>/dev/null | first)"`,
    'say rootfs "$(findmnt -n -o FSTYPE / 2>/dev/null | first)"',
    'say tz "$(t timedatectl show -p Timezone --value 2>/dev/null | first)"',
    'say ntp "$(t timedatectl show -p NTP --value 2>/dev/null | first)"',
    'if [ -n "$Z" ] && [ -f "/usr/share/zoneinfo/$Z" ]; then say zone yes; fi',
    `say conn "$(printf '%s' "$SSH_CONNECTION" | first)"`,
    // pkg <name>: dpkg's status; unit <name>: whether systemd has it enabled, and active.
    `pkg() { say pkg "$1" "$(dpkg-query -W -f='\${Status}' -- "$1" 2>/dev/null | first)"; }`,
    'unit() { say unit "$1" "$(t systemctl is-enabled -- "$1" 2>/dev/null | first)" "$(t systemctl is-active -- "$1" 2>/dev/null | first)"; }',
    // user <name>: its uid and groups when it exists, NOPASSWD in what sudo lets it run (as root only), and whether it
    // is in an admin group, which a long group list cut to one field could hide (review of #330).
    'nopasswd() { if r sudo -n -l -U "$1" 2>/dev/null | grep -q NOPASSWD; then printf yes; fi; }',
    `admin() { if id -nG -- "$1" 2>/dev/null | tr ' ' '\\n' | grep -qxE ${shellQuote([...ADMIN_GROUPS].join('|'))}; then printf yes; fi; }`,
    `user() { local p; p=$(getent passwd -- "$1" 2>/dev/null) || return 0; say user "$1" "$(printf '%s' "$p" | cut -d: -f3 | first)" "$(id -nG -- "$1" 2>/dev/null | first)" "$(nopasswd "$1")" "$(admin "$1")" "$(id -gn -- "$1" 2>/dev/null | first)" "$(printf '%s' "$p" | cut -d: -f7 | first)"; }`,
    // grp <name>: whether a group of that name is there, as useradd --user-group would make it (review of #338).
    'grp() { if getent group -- "$1" >/dev/null 2>&1; then say group "$1"; fi; }',
    // login <name>: sshd's effective settings for a new session of that user from where this one comes from.
    'c=($SSH_CONNECTION)',
    `login() { case "\${c[0]}\${c[2]}\${c[3]}" in ''|*[!0-9A-Fa-f.:]*) return ;; esac; ` +
      `r sshd -T -C "user=$1,host=\${c[0]},addr=\${c[0]},laddr=\${c[2]},lport=\${c[3]}" 2>/dev/null | ` +
      `while read -r k v; do case "$k" in ${SSHD_KEYWORDS.join('|')}) say sshd "$1" "$k" "$(printf '%s' "$v" | first)" ;; esac; done; }`,
    ...call('pkg', names('packages', request.packages, PACKAGE, LIST_MAX)),
    ...call('unit', names('units', request.units, UNIT, LIST_MAX)),
    ...call('user', names('users', request.users, UNIX_NAME, NAMES_MAX)),
    ...call('grp', request.users),
    'say www "$(stat -c %U -- /var/www 2>/dev/null | first)" "$(if [ -L /var/www ]; then printf link; fi)"',
    `if r grep -qisE '^[[:space:]]*Match[[:space:]]' -- /etc/ssh/sshd_config /etc/ssh/sshd_config.d/*.conf; then say match yes; fi`,
    ...call('login', names('logins', request.sshdLogins, UNIX_NAME, NAMES_MAX)),
    // The tools' own versions, run from / so no project file there is read, without Composer's plugins or scripts, and
    // only Ubuntu's node: a user's own on the PATH can't make the module look done (review of #330). Each runs only as a
    // file of root's, not a link, since the login may be root (review of #343).
    'if [ -x /usr/local/bin/composer ] && [ ! -L /usr/local/bin/composer ] && [ "$(stat -c %u -- /usr/local/bin/composer)" = 0 ]; then say composer "$(cd / && t /usr/local/bin/composer --no-plugins --no-scripts --no-interaction --version 2>/dev/null | first)"; fi',
    // /usr/bin/node may be a link (Debian's node → nodejs): its target runs, when it is root's and under /usr.
    'n=$(readlink -f -- /usr/bin/node 2>/dev/null); case "$n" in /usr/*) if [ -x "$n" ] && [ "$(stat -c %u -- "$n")" = 0 ]; then say node "$(cd / && t "$n" --version 2>/dev/null | first)"; fi ;; esac',
    'true',
  ].join('\n');
}

const cut = (text: string | undefined): string => (text ?? '').slice(0, FIELD_MAX);
const yes = (value: string | undefined): boolean => value === 'yes';

/** The script's output as facts: only what `request` asked for, each field checked. */
export function parseFacts(output: string, marker: string, request: FactsRequest): ProvisionRead {
  const single = new Map<string, string[]>();
  const packages = new Set<string>();
  const units = new Map<string, { enabled: boolean; active: boolean }>();
  const users = new Map<string, ProvisionUser>();
  const sshd = new Map<string, Map<string, string>>();
  const wantedPackages = new Set(request.packages);
  const wantedUnits = new Set(request.units);
  const wantedUsers = new Set(request.users);
  const existingGroups = new Set<string>();
  const wantedLogins = new Set(request.sshdLogins);
  for (const [key = '', ...fields] of framedLines(output, marker)) {
    const [name = '', a, b, c, d, e = '', f = ''] = fields;
    switch (key) {
      case 'pkg':
        if (wantedPackages.has(name) && a === 'install ok installed') packages.add(name);
        break;
      case 'group':
        if (wantedUsers.has(name)) existingGroups.add(name);
        break;
      case 'unit':
        if (wantedUnits.has(name) && !units.has(name))
          units.set(name, { enabled: a === 'enabled', active: b === 'active' });
        break;
      case 'user':
        if (wantedUsers.has(name) && !users.has(name) && /^\d{1,10}$/.test(a ?? ''))
          users.set(name, {
            uid: Number(a),
            groups: cut(b)
              .split(' ')
              .filter((group) => UNIX_NAME.test(group)),
            nopasswd: c === 'yes',
            admin: d === 'yes',
            primaryGroup: UNIX_NAME.test(e) ? e : null,
            shell: SHELL.test(f) ? f : null,
          });
        break;
      case 'sshd': {
        if (!wantedLogins.has(name) || !KEYWORDS.has(a ?? '') || !SSHD_VALUE.test(cut(b))) break;
        const settings = sshd.get(name) ?? new Map<string, string>();
        if (!settings.has(a!)) settings.set(a!, cut(b));
        sshd.set(name, settings);
        break;
      }
      default:
        if (!single.has(key)) single.set(key, fields);
    }
  }
  const field = (key: string): string | undefined => single.get(key)?.[0];
  const swap = field('swap') ?? '';
  const rootFs = field('rootfs') ?? '';
  const timezone = field('tz') ?? '';
  const ntp = field('ntp');
  const connection = cut(field('conn'));
  const www = field('www') ?? '';
  return {
    systemd: yes(field('systemd')),
    apt: yes(field('apt')),
    swapKb: /^\d{1,15}$/.test(swap) ? Number(swap) : 0,
    rootFs: FS_TYPE.test(rootFs) ? rootFs : null,
    timezone: ProvisionTimezoneSchema.safeParse(timezone).success ? timezone : null,
    ntp: ntp === 'yes' ? true : ntp === 'no' ? false : null,
    zoneKnown: yes(field('zone')),
    connection: parseSshConnection(connection) === null ? null : connection,
    packages,
    units,
    users,
    existingGroups,
    wwwOwner: UNIX_NAME.test(www) ? www : null,
    wwwLink: single.get('www')?.[1] === 'link',
    sshdMatch: yes(field('match')),
    sshd,
    composer: /\b(\d{1,3}\.\d{1,3}(?:\.\d{1,3})?)\b/.exec(cut(field('composer')))?.[1] ?? null,
    nodeMajor: Number(/^v(\d{1,3})\.\d+/.exec(cut(field('node')))?.[1] ?? Number.NaN) || null,
  };
}

/** Runs the read over `session`: TOOL_FAILED (never the Server's stderr) when it fails. */
export async function readFacts(
  session: SshSession,
  request: FactsRequest,
  marker: string,
  signal?: AbortSignal,
): Promise<ProvisionRead> {
  const output = await runRemote(session, factsScript(marker, request), 'read what provisioning needs', {
    ...withSignal(signal),
    maxOutputBytes: 256 * 1024,
  });
  return parseFacts(output, marker, request);
}

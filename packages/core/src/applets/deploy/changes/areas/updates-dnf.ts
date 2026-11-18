import {
  MONITOR_PLANNED_PACKAGES_MAX,
  MONITOR_RPM_VERSION_PATTERN,
  suiteError,
  type MonitorPlannedPackage,
  type Server,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import { CHECK_UPDATE_AWK, dnfUpdate, plainEvr } from '#core/servers/dnf';
import { framedLines } from '#core/servers/frame';
import { newMarker, runRemote, withSignal } from '#core/servers/remote';
import { rootFunction } from '#core/servers/root-reads';
import { shellQuote } from '#core/util/shell-quote';
import type { RootPrivilege } from '#core/applets/deploy/jobs/privilege';
import { hostsOf, type UpdatesRead } from './upkeep-read';

// The `updates` area on the RHEL family (server observability, item 6): what dnf offers, read as root through a named
// builder whose values are shellQuote'd and whose output is framed. dnf's metadata is refreshed (the cache refresh the
// plan names), then `check-update` lists every update and `check-update --security` the security ones; each becomes a
// pin of its NEVRA. rpm's database gives the versions installed now. What the Server prints is checked against rpm's
// patterns, and none of it reaches an error message.

export const DNF_UPDATES_HEADER = '# updates: dnf refresh and check';

const SAY = `say() { local IFS=$'\\037'; printf '\\036%s\\037%s\\n' "$K" "$*"; }`;
/** Drops every control character but the line break, the framing's own too, so no value read splits a line. */
const PLAIN = `tr -d '\\000-\\011\\013-\\037\\177'`;
const LINES_MAX = MONITOR_PLANNED_PACKAGES_MAX * 2;
const INSTALLED_MAX = 20_000;
const OUTPUT_MAX_BYTES = 4 * 1024 * 1024;
/** check-update's exit status: 100 with updates, 0 with none; anything else is an error. */
const CHECKED = new Set([0, 100]);

/**
 * dnf's metadata refreshed as root, when, and the hosts its enabled repositories name; then every update and every
 * security update `check-update` offers, each with its exit status, and the versions rpm has installed.
 */
export function dnfUpdatesScript(marker: string, root: RootPrivilege): string {
  return [
    DNF_UPDATES_HEADER,
    `K=${shellQuote(marker)}`,
    'PATH="$PATH:/usr/local/sbin:/usr/sbin:/sbin"',
    SAY,
    rootFunction(root, 'kept'),
    'if r dnf -q -y makecache >/dev/null 2>&1 </dev/null; then say refreshed "$(date -u +%s)"; else say refreshed failed; fi',
    `r dnf -q repoinfo --enabled 2>/dev/null </dev/null | grep -oiE 'https?://[^[:space:],]+' | sort -u | head -n 50 | ` +
      `${PLAIN} | while IFS= read -r l; do say site "$l"; done`,
    'offered() { # <key> [check-update options]',
    '  local key=$1 out status',
    '  shift',
    '  out=$(r env LC_ALL=C dnf -q check-update "$@" 2>/dev/null </dev/null)',
    '  status=$?',
    `  printf '%s\\n' "$out" | awk ${shellQuote(CHECK_UPDATE_AWK)} | head -n ${LINES_MAX + 1} | ${PLAIN} |`,
    `    while IFS=' ' read -r p v repo; do say "$key" "$p" "$v"; done`,
    '  say "$key-status" "$status"',
    '}',
    'offered all',
    'offered security --security',
    `rpm -qa --qf '%{NAME}.%{ARCH} %{EPOCHNUM}:%{VERSION}-%{RELEASE}\\n' 2>/dev/null </dev/null | ` +
      `head -n ${INSTALLED_MAX} | ${PLAIN} | while IFS=' ' read -r p v; do say installed "$p" "$v"; done`,
    'true',
  ].join('\n');
}

const cantPin = (server: Server) =>
  suiteError('TOOL_FAILED', `dnf on ${server.name} listed a package or version that can’t be pinned`, {
    hint: 'Plan the updates by package, leaving that one out, or install it on the server by hand.',
  });

/**
 * The updates `selection` would install on the Server: dnf's metadata refreshed as root, and each security update,
 * each update, or each update of the packages named, pinned to the build `check-update` offers. None when nothing is
 * pending. TOOL_FAILED when dnf can't refresh or check, or lists what can't be pinned.
 */
export async function readDnfUpdates(
  session: SshSession,
  server: Server,
  root: RootPrivilege,
  selection: 'security' | 'all' | readonly string[],
  signal?: AbortSignal,
): Promise<UpdatesRead> {
  const marker = newMarker();
  const rows = framedLines(
    await runRemote(session, dnfUpdatesScript(marker, root), 'check dnf’s updates', {
      maxOutputBytes: OUTPUT_MAX_BYTES,
      ...withSignal(signal),
    }),
    marker,
  );
  const value = (key: string) => rows.find(([found]) => found === key)?.[1] ?? '';
  const refreshed = value('refreshed');
  if (!/^\d{1,12}$/.test(refreshed))
    throw suiteError('TOOL_FAILED', `dnf couldn’t refresh its metadata on ${server.name}`, {
      hint: 'Run sudo dnf makecache on the server to see why.',
    });
  if (!['all-status', 'security-status'].every((key) => CHECKED.has(Number(value(key) || 'x'))))
    throw suiteError('TOOL_FAILED', `dnf couldn’t check for updates on ${server.name}`, {
      hint: 'Run sudo dnf check-update on the server to see why.',
    });

  /** Each update of `key`'s list, by `<name>.<arch>`; TOOL_FAILED for any it can't pin, or one listed twice. */
  const offered = (key: string) => {
    const found = new Map<string, { name: string; arch: string; evr: string }>();
    for (const [, nameArch = '', evr = ''] of rows.filter(([row]) => row === key)) {
      const update = dnfUpdate(nameArch, evr);
      if (update === null || found.has(nameArch) || found.size >= LINES_MAX) throw cantPin(server);
      found.set(nameArch, update);
    }
    return found;
  };
  const all = offered('all');
  const security = offered('security');
  const installed = new Map(
    rows.flatMap(([key, nameArch, evr]) =>
      key === 'installed' && nameArch !== undefined && MONITOR_RPM_VERSION_PATTERN.test(plainEvr(evr ?? ''))
        ? [[nameArch, plainEvr(evr ?? '')]]
        : [],
    ),
  );
  const wanted =
    selection === 'security'
      ? [...security.keys()]
      : selection === 'all'
        ? [...all.keys()]
        : [...all.keys()].filter((nameArch) => selection.includes(all.get(nameArch)!.name));
  const packages: MonitorPlannedPackage[] = wanted.map((nameArch) => {
    const update = (security.get(nameArch) ?? all.get(nameArch))!;
    return {
      name: update.name,
      arch: update.arch,
      from: installed.get(nameArch) ?? null,
      to: update.evr,
      security: security.get(nameArch)?.evr === update.evr,
    };
  });
  return {
    refreshedAt: new Date(Number(refreshed) * 1000).toISOString(),
    packages,
    // dnf runs without --allowerasing: it removes nothing to make room, and a transaction that would have to fails.
    removes: [],
    hosts: hostsOf(rows.flatMap(([key, site]) => (key === 'site' && site !== undefined ? [site] : []))),
  };
}

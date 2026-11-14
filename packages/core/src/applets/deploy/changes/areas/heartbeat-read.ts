import { brand } from '@suite/brand';
import {
  BACKUP_SLUG_PATTERN,
  HEARTBEAT_EVERY_MINUTES,
  HEARTBEATS_MAX,
  type ServerHeartbeat,
  type ServerHeartbeatPing,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import { framedLines } from '#core/servers/frame';
import { newMarker, runRemote, withSignal } from '#core/servers/remote';
import { shellQuote } from '#core/util/shell-quote';
import { unixTime } from './unit-state';

// A heartbeat's names (deploy Phase 4 plan §3.5), and what deploy.heartbeats.list reads from the Server, read-only:
// each heartbeat's service, its timer's interval, and the backup whose service pings it after it ends. It reads only
// the units, which are 0644, as the login: never a heartbeat's file, which holds its URL and only root reads. The
// script inserts nothing but fixed text and shellQuote'd values; its output is framed with a random marker, cut on the
// Server and parsed strictly here: it is the Server's own.

const exe = brand.executableName;
const UNITS = '/etc/systemd/system';

/** `<exe>-heartbeat-<slug>`: its service, its `-fail` service and its timer. */
export const heartbeatUnitOf = (slug: string): string => `${exe}-heartbeat-${slug}`;

/** A heartbeat's units, and the files that hold its URL and its failure URL (root's, 0600, never managed paths). */
export function heartbeatPaths(slug: string) {
  const unit = `${UNITS}/${heartbeatUnitOf(slug)}`;
  return {
    service: `${unit}.service`,
    fail: `${unit}-fail.service`,
    timer: `${unit}.timer`,
    conf: `/etc/${exe}/heartbeat-${slug}.conf`,
    failConf: `/etc/${exe}/heartbeat-${slug}-fail.conf`,
  };
}

/** The listing script's first line, so tests can tell it apart. */
export const HEARTBEAT_LIST_HEADER = '# heartbeats (read-only)';

/**
 * Reads each heartbeat's service (at most HEARTBEATS_MAX), its timer's interval and the last run of its two units, and
 * each backup's OnSuccess= line.
 */
export function heartbeatListScript(marker: string): string {
  return [
    HEARTBEAT_LIST_HEADER,
    `K=${shellQuote(marker)}; X=${shellQuote(exe)}`,
    'shopt -s nullglob',
    `say() { local IFS=$'\\037'; printf '\\036%s\\037%s\\n' "$K" "$*"; }`,
    `line() { head -c 512 | head -n 1 | tr -d '\\000-\\037\\177'; }`,
    // A unit's last run, said as `<key> <slug> <finished> <Result> <ExecMainStatus>`: `finished` is `@<seconds>`, or
    // empty when it never ran.
    'ran() { local p; local -a v=(); for p in ExecMainExitTimestamp Result ExecMainStatus; do ' +
      'v+=("$(systemctl show --timestamp=unix -P "$p" -- "$3" 2>/dev/null </dev/null | line)"); done; ' +
      'say "$1" "$2" "${v[@]}"; }',
    'n=0',
    `for u in ${UNITS}/"$X"-heartbeat-*.service; do`,
    `  s=\${u#${UNITS}/"$X"-heartbeat-}; s=\${s%.service}`,
    '  case "$s" in \'\'|*[!a-z0-9-]*|*-fail) continue ;; esac',
    `  n=$((n + 1)); [ "$n" -le ${HEARTBEATS_MAX} ] || break`,
    `  say heartbeat "$s" "$(sed -n 's/^OnUnitActiveSec=//p' "${UNITS}/$X-heartbeat-$s.timer" 2>/dev/null | line)"`,
    // Its last ping, and its last failure ping (a failed backup's): when each unit last finished, and how.
    '  ran ping "$s" "$X-heartbeat-$s.service"',
    '  ran failping "$s" "$X-heartbeat-$s-fail.service"',
    'done',
    'n=0',
    `for u in ${UNITS}/"$X"-backup-*.service; do`,
    `  s=\${u#${UNITS}/"$X"-backup-}; s=\${s%.service}`,
    '  case "$s" in \'\'|*[!a-z0-9-]*) continue ;; esac',
    `  n=$((n + 1)); [ "$n" -le ${HEARTBEATS_MAX} ] || break`,
    `  say after "$s" "$(sed -n 's/^OnSuccess=//p' "$u" 2>/dev/null | line)"`,
    'done',
    'true',
  ].join('\n');
}

/** The heartbeat an `OnSuccess=` value names (`<exe>-heartbeat-<slug>.service`), or null. */
export function pingedBy(value: string): string | null {
  const prefix = heartbeatUnitOf('');
  if (!value.startsWith(prefix) || !value.endsWith('.service')) return null;
  const slug = value.slice(prefix.length, -'.service'.length);
  return BACKUP_SLUG_PATTERN.test(slug) ? slug : null;
}

/** systemd's `OnUnitActiveSec=` as written by heartbeat.timer (`<n>min`), when it's an interval the contract has. */
function everyOf(value: string): ServerHeartbeat['every'] {
  const minutes = Number(/^(\d{1,2})min$/.exec(value)?.[1]);
  return HEARTBEAT_EVERY_MINUTES.find((every) => every === minutes) ?? null;
}

export type HeartbeatUnits = Map<string, Pick<ServerHeartbeat, 'every' | 'after' | 'lastPing'>>;

/** A unit's last run: when it finished and whether curl succeeded; null when it never ran. */
function pingOf(finished: string, result: string, status: string, fail: boolean): ServerHeartbeatPing | null {
  const at = unixTime(finished);
  return at === null ? null : { at, ok: result === 'success' && status === '0', fail };
}

/**
 * The listing's output: each heartbeat installed, with its interval, the backup it pings after, and its last ping (the
 * newer of its ping and its failure ping), absent before the first.
 */
export function parseHeartbeatList(output: string, marker: string): HeartbeatUnits {
  const found: HeartbeatUnits = new Map();
  const after = new Map<string, string>();
  const pings = new Map<string, ServerHeartbeatPing>();
  for (const [key = '', slug = '', value = '', result = '', status = ''] of framedLines(output, marker)) {
    if (!BACKUP_SLUG_PATTERN.test(slug)) continue;
    if (key === 'heartbeat' && !found.has(slug) && found.size < HEARTBEATS_MAX)
      found.set(slug, { every: everyOf(value), after: null });
    const pinged = key === 'after' ? pingedBy(value) : null;
    if (pinged !== null && !after.has(pinged)) after.set(pinged, slug);
    const ping =
      key === 'ping' || key === 'failping' ? pingOf(value, result, status, key === 'failping') : null;
    const known = pings.get(slug);
    if (ping !== null && (known === undefined || ping.at > known.at)) pings.set(slug, ping);
  }
  for (const [slug, heartbeat] of found) {
    heartbeat.after = after.get(slug) ?? null;
    const ping = pings.get(slug);
    if (ping !== undefined) heartbeat.lastPing = ping;
  }
  return found;
}

/** The Server's heartbeats as its units say, read over `session`: TOOL_FAILED (never its stderr) when the read fails. */
export async function listHeartbeatUnits(session: SshSession, signal?: AbortSignal): Promise<HeartbeatUnits> {
  const marker = newMarker();
  const output = await runRemote(session, heartbeatListScript(marker), 'list the heartbeats', {
    maxOutputBytes: 256 * 1024,
    ...withSignal(signal),
  });
  return parseHeartbeatList(output, marker);
}

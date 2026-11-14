import { suiteError, type MonitorScanTarget } from '@suite/contracts';

// Monitor applet design §4.5 and §4.13: an error group's key is 32 hex characters of a fingerprint, the same for the
// same error on every Server, so its id adds the Server: `<key>.<serverId>`. Times from params are ISO strings.

const GROUP_ID = /^([0-9a-f]{32})\.(.+)$/;

export const monitorGroupId = (serverId: string, key: string): string => `${key}.${serverId}`;

/** The group's key and Server, or null for an id that isn't one. */
export function parseMonitorGroupId(groupId: string): { key: string; serverId: string } | null {
  const match = GROUP_ID.exec(groupId);
  return match ? { key: match[1] as string, serverId: match[2] as string } : null;
}

/** The key of a group of `serverId`, or null when the id belongs to another Server or isn't one. */
export function monitorGroupKey(serverId: string, groupId: string): string | null {
  const parsed = parseMonitorGroupId(groupId);
  return parsed?.serverId === serverId ? parsed.key : null;
}

// A scan's id names its target too (WP 16.10), so monitor.scans.get finds its store: `<uuid>.s.<serverId>` or
// `<uuid>.p.<projectId>`.
const SCAN_ID = /^([0-9a-f-]{36})\.([sp])\.(.+)$/;

export const monitorScanId = (target: MonitorScanTarget, uuid: string): string =>
  'serverId' in target ? `${uuid}.s.${target.serverId}` : `${uuid}.p.${target.projectId}`;

/** The scan's target, or null for an id that isn't one. */
export function parseMonitorScanId(scanId: string): MonitorScanTarget | null {
  const match = SCAN_ID.exec(scanId);
  if (!match) return null;
  const id = match[3] as string;
  return match[2] === 's' ? { serverId: id } : { projectId: id };
}

/** Epoch milliseconds of an ISO time from params; INVALID_INPUT invalidRange for one that isn't. */
export function timeMs(text: string): number {
  const ms = Date.parse(text);
  if (Number.isNaN(ms)) throw suiteError('INVALID_INPUT', 'Not a time', { data: { reason: 'invalidRange' } });
  return ms;
}

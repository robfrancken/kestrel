import { NEEDRESTART_FIXED, NEEDRESTART_PATCHED } from '#core/servers/monitor-read';
import { compareDpkgVersions, isDpkgVersion } from '../versions/dpkg';

// needrestart too old to run as root (CVE-2024-48990, servers/monitor-read.ts) is never run: the access read reports
// `needrestartOld`, and its fix is upgrading needrestart. The read helper checks the same again before it runs it.

/** Whether `version` (dpkg's, of the needrestart package) is safe to run: 3.8 or newer, or the distro's patched build. */
export function needrestartSafe(version: string | null, os: { id: string; version: string } | null): boolean {
  if (version === null || !isDpkgVersion(version)) return false;
  // The upstream part: no epoch, no Debian revision.
  const upstream = version.replace(/^\d+:/, '').replace(/-[^-]*$/, '');
  if (compareDpkgVersions(upstream, NEEDRESTART_FIXED) >= 0) return true;
  const key = os === null ? '' : `${os.id}:${os.version}`;
  const patched = Object.hasOwn(NEEDRESTART_PATCHED, key) ? NEEDRESTART_PATCHED[key] : undefined;
  return patched !== undefined && compareDpkgVersions(version, patched) >= 0;
}

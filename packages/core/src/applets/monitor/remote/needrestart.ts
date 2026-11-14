import { compareDpkgVersions, isDpkgVersion } from '../versions/dpkg';

// needrestart below 3.8 runs the interpreters of the processes it scans with environment those processes control
// (CVE-2024-48990, -48991, -48992, -11003): run as root, it gives a local user (the app's) root. Upstream fixed it in
// 3.8, and each distro patched its own build (Ubuntu's USN-7117-1, Debian's DSA-5815-1 and DLA-3957-1). A version
// older than both is never run: the access read reports `needrestartOld`, and its fix is upgrading needrestart.

const FIXED_UPSTREAM = '3.8';
/** The first patched build of each release that shipped an older needrestart, by os-release `ID:VERSION_ID`. */
const PATCHED: Readonly<Record<string, string>> = {
  'ubuntu:24.10': '3.6-8ubuntu4.2',
  'ubuntu:24.04': '3.6-7ubuntu4.3',
  'ubuntu:22.04': '3.5-5ubuntu2.2',
  'ubuntu:20.04': '3.4-6ubuntu0.1+esm1',
  'debian:12': '3.6-4+deb12u2',
  'debian:11': '3.5-4+deb11u4',
};

/** Whether `version` (dpkg's, of the needrestart package) is safe to run: 3.8 or newer, or the distro's patched build. */
export function needrestartSafe(version: string | null, os: { id: string; version: string } | null): boolean {
  if (version === null || !isDpkgVersion(version)) return false;
  // The upstream part: no epoch, no Debian revision.
  const upstream = version.replace(/^\d+:/, '').replace(/-[^-]*$/, '');
  if (compareDpkgVersions(upstream, FIXED_UPSTREAM) >= 0) return true;
  const key = os === null ? '' : `${os.id}:${os.version}`;
  const patched = Object.hasOwn(PATCHED, key) ? PATCHED[key] : undefined;
  return patched !== undefined && compareDpkgVersions(version, patched) >= 0;
}

import { MONITOR_RPM_ARCH_PATTERN, MONITOR_RPM_VERSION_PATTERN, RPM_PACKAGE_PATTERN } from '@suite/contracts';

// dnf's `check-update` as the applets read it (server observability, item 6): each update it offers is a package
// (`<name>.<arch>`), the `[epoch:]version-release` it goes to and the repository it comes from. What {applet.deploy}'s
// `updates` area pins on the RHEL family is its NEVRA, `<name>-[epoch:]version-release.<arch>`. The values are the
// Server's text, checked here against rpm's own patterns.

/** The OS ids whose updates dnf installs: the RHEL family, and the other dnf-based distributions. */
const DNF_OS = new Set(['rhel', 'rocky', 'almalinux', 'centos', 'fedora', 'ol']);

/** The package manager a Server's updates go through, from its os-release id; null for one neither handles. */
export function packageManagerOf(os: { id: string } | null): 'apt' | 'dnf' | null {
  if (os === null) return null;
  if (os.id === 'ubuntu' || os.id === 'debian') return 'apt';
  return DNF_OS.has(os.id) ? 'dnf' : null;
}

/**
 * Joins `check-update`'s rows into one line each, `<name>.<arch> <evr> <repo>`, and stops at its "Obsoleting Packages"
 * part. dnf wraps a row whose name is too long for its column: the name on a line of its own, the rest on the next.
 * Shared by the plan's read and the job's check (apply.sh), so both read the list the same way.
 */
export const CHECK_UPDATE_AWK =
  '/^Obsoleting/ {exit} NF == 1 {held = $1; next} held != "" && NF >= 2 {print held, $1, $2; held = ""; next} ' +
  'NF >= 3 {print $1, $2, $3} {held = ""}';

export interface DnfUpdate {
  name: string;
  arch: string;
  /** `[epoch:]version-release`, the epoch only when it isn't 0. */
  evr: string;
}

const EPOCH_ZERO = /^0:/;

/** An `[epoch:]version-release` with a 0 epoch left out, as dnf writes it in a NEVRA. */
export const plainEvr = (evr: string): string => evr.replace(EPOCH_ZERO, '');

/** `<name>.<arch>` and an `[epoch:]version-release`, when each fits rpm's patterns; null otherwise. */
export function dnfUpdate(nameArch: string, evr: string): DnfUpdate | null {
  const dot = nameArch.lastIndexOf('.');
  const name = nameArch.slice(0, dot);
  const arch = nameArch.slice(dot + 1);
  const plain = plainEvr(evr);
  return dot > 0 &&
    RPM_PACKAGE_PATTERN.test(name) &&
    MONITOR_RPM_ARCH_PATTERN.test(arch) &&
    MONITOR_RPM_VERSION_PATTERN.test(plain)
    ? { name, arch, evr: plain }
    : null;
}

/** The NEVRA dnf takes for exactly that build: `<name>-[epoch:]version-release.<arch>`. */
export const nevra = ({ name, arch, evr }: DnfUpdate): string => `${name}-${evr}.${arch}`;

/** A NEVRA as a change set pins it: rpm's characters only, never one that reads as an option. */
export const NEVRA_PATTERN = new RegExp(
  `^${RPM_PACKAGE_PATTERN.source.slice(1, -1)}-${MONITOR_RPM_VERSION_PATTERN.source.slice(1, -1)}\\.` +
    `${MONITOR_RPM_ARCH_PATTERN.source.slice(1, -1)}$`,
);

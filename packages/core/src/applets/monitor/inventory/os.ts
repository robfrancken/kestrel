import { rpmOrigin } from '#core/eol/origin';
import { DPKG_PACKAGE_PATTERN, RPM_PACKAGE_PATTERN } from '../remote/values';
import { isDpkgVersion } from '../versions/dpkg';
import { isRpmVersion } from '../versions/rpm';
import { keep, type FoundPackage } from './types';

// Monitor applet design §4.6 step 1, "OS" (WP 16.10): the OS's packages as OSV names them. OSV lists Debian's and
// Ubuntu's by source package, so a dpkg inventory is each installed (`ii`) package's source name and source version.
// The ecosystem is `Debian:<major>`, or `Ubuntu:<version>` with `:LTS` for an LTS release, and a `+esm` version goes
// under `Ubuntu:Pro:<version>:LTS`. rpm's is each package's name and `epoch:version-release`, as `AlmaLinux:<major>`
// or `Rocky Linux:<major>`. Other systems (RHEL itself needs a CPE-shaped ecosystem) have no OS inventory yet.
//
// Only a package whose installed version came from the distro's official archives (Ubuntu Pro's and ESM's included)
// is public: one from a PPA, a vendor's repository or a .deb installed by hand is private, listed and never sent, as a
// private Composer or npm package is (§4.15, the maintainer's decision after the security review). Unknown is private.

const MAJOR = /^(\d{1,3})(?:\.\d{1,3})*$/;
const UBUNTU = /^(\d{2})\.(\d{2})$/;

/** The OS's package ecosystem, or null for one OSV can't be asked about by name. */
export interface OsEcosystem {
  family: 'dpkg' | 'rpm';
  /** The ecosystem of a package at `version`. */
  of(version: string): string;
}

export function osEcosystem(os: { id: string; version: string } | null): OsEcosystem | null {
  if (os === null) return null;
  if (os.id === 'debian') {
    const major = MAJOR.exec(os.version)?.[1];
    return major === undefined ? null : { family: 'dpkg', of: () => `Debian:${major}` };
  }
  if (os.id === 'ubuntu') {
    const match = UBUNTU.exec(os.version);
    if (!match) return null;
    // An LTS is an even year's April release.
    const lts = Number(match[1]) % 2 === 0 && match[2] === '04';
    const plain = `Ubuntu:${os.version}${lts ? ':LTS' : ''}`;
    return {
      family: 'dpkg',
      of: (version) => (lts && version.includes('+esm') ? `Ubuntu:Pro:${os.version}:LTS` : plain),
    };
  }
  const name = os.id === 'almalinux' ? 'AlmaLinux' : os.id === 'rocky' ? 'Rocky Linux' : null;
  const major = MAJOR.exec(os.version)?.[1];
  return name === null || major === undefined ? null : { family: 'rpm', of: () => `${name}:${major}` };
}

/**
 * `dpkg-query -W -f '${binary:Package}\t${Version}\t${source:Package}\t${source:Version}\t${db:Status-Abbrev}\n'`'s
 * lines, as the installed source packages. A package built from itself has no source fields: its own name (without
 * `:arch`) and version stand in.
 */
export function parseDpkg(
  lines: readonly string[],
  ecosystem: OsEcosystem,
  official: (binary: string) => boolean,
): FoundPackage[] {
  const found: FoundPackage[] = [];
  for (const line of lines) {
    const [binary = '', version = '', source = '', sourceVersion = '', status = ''] = line.split('\t');
    if (!status.startsWith('ii')) continue;
    const own = binary.split(':')[0] ?? '';
    const name = source || own;
    const at = sourceVersion || version;
    if (!DPKG_PACKAGE_PATTERN.test(name) || !isDpkgVersion(at)) continue;
    // A source package is private when any of its installed binaries isn't the archives' (keep merges them).
    found.push({ ecosystem: ecosystem.of(at), name, version: at, dev: false, privateSource: !official(own) });
  }
  return keep(found);
}

/**
 * `rpm -qa --qf '%{NAME}\t%{EPOCHNUM}:%{VERSION}-%{RELEASE}\t%{SOURCERPM}\t%{VENDOR}\n'`'s lines; rpm's own keys are
 * left out. AlmaLinux's and Rocky's own builds are public; every other vendor's (EPEL, Remi, a company's) private.
 */
export function parseRpm(lines: readonly string[], ecosystem: OsEcosystem): FoundPackage[] {
  const found: FoundPackage[] = [];
  for (const line of lines) {
    const [name = '', version = '', source = '', vendor = ''] = line.split('\t');
    if (name === 'gpg-pubkey' || source === '(none)') continue;
    if (!RPM_PACKAGE_PATTERN.test(name) || !isRpmVersion(version)) continue;
    found.push({
      ecosystem: ecosystem.of(version),
      name,
      version,
      dev: false,
      privateSource: rpmOrigin(vendor) !== 'distro',
    });
  }
  return keep(found);
}

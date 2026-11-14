import type { MonitorEolOrigin } from '@suite/contracts';

// Where an installed package came from (monitor applet design §4.7). On apt, `apt-cache policy <packages>` lists the
// sources of each package's installed version (the `***` line's), and `apt-cache policy` alone each source's Release
// fields: the Origin a mirror keeps (`o=Ubuntu`), so a cloud's or a hosting company's mirror of the archive still
// reads as the distro's. On rpm, the package's Vendor says it. Everything here is the server's own output: it is
// matched against fixed patterns and never shown.

/** Most trusted first: a version in both the archive and somewhere else counts as the archive's. */
const ORDER: readonly MonitorEolOrigin[] = [
  'distro',
  'distroUniverse',
  'ppa',
  'nodesource',
  'nginxOrg',
  'upstream',
];

const PPA_HOSTS: ReadonlySet<string> = new Set(['ppa.launchpadcontent.net', 'ppa.launchpad.net']);
/** The archives' own hosts, for a source whose Release fields weren't read. */
const UBUNTU_HOST = /(?:^|\.)(?:archive|security|ports)\.ubuntu\.com$/;
const DEBIAN_HOST = /(?:^|\.)debian\.org$/;
/** Ubuntu's components with no guaranteed security updates without Ubuntu Pro. */
const COMMUNITY: ReadonlySet<string> = new Set(['universe', 'multiverse']);

const HEADER = /^([a-z0-9][a-z0-9.+-]*)(?::[a-z0-9-]+)?:$/;
const INSTALLED = /^ \*\*\* \S+ -?\d+$/;
const OTHER_VERSION = /^ {5}\S+ -?\d+$/;
const SOURCE = /^ {6,}-?\d+ (\S.*)$/;

/** `apt-cache policy <packages>`'s lines: each package's installed version's sources (`<uri> <suite> <arch> Packages`). */
export function installedSources(lines: readonly string[]): Map<string, string[]> {
  const sources = new Map<string, string[]>();
  let current: string[] | null = null;
  let installed = false;
  for (const line of lines) {
    const header = HEADER.exec(line);
    if (header) {
      const name = header[1] ?? '';
      current = sources.get(name) ?? [];
      sources.set(name, current);
      installed = false;
    } else if (INSTALLED.test(line)) installed = true;
    else if (OTHER_VERSION.test(line)) installed = false;
    else if (installed && current) {
      const source = SOURCE.exec(line)?.[1];
      if (source !== undefined) current.push(source);
    }
  }
  return sources;
}

/** The fields of a Release line this reads: its Origin and component. */
const RELEASE_KEYS: ReadonlySet<string> = new Set(['o', 'c']);

/** A Release line's Origin and component (`v=24.04,o=Ubuntu,a=noble-updates,n=noble,l=Ubuntu,c=universe,b=amd64`). */
export function releaseFields(text: string): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const pair of text.split(',')) {
    const at = pair.indexOf('=');
    const key = pair.slice(0, Math.max(at, 0));
    if (RELEASE_KEYS.has(key)) fields[key] = pair.slice(at + 1);
  }
  return fields;
}

function hostOf(uri: string): string {
  try {
    return new URL(uri).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/** One source's origin; null for dpkg's own status file, which only says the version is installed. */
export function sourceOrigin(
  source: string,
  release: Record<string, string> | undefined,
): MonitorEolOrigin | null {
  const [uri = '', suite = ''] = source.split(' ');
  if (!/^[a-z][a-z0-9+.-]*:/.test(uri)) return null;
  const host = hostOf(uri);
  const origin = release?.['o'] ?? '';
  if (PPA_HOSTS.has(host) || origin.startsWith('LP-PPA-')) return 'ppa';
  if (host === 'deb.nodesource.com') return 'nodesource';
  if (host === 'nginx.org') return 'nginxOrg';
  const ubuntu = origin === 'Ubuntu' || (release === undefined && UBUNTU_HOST.test(host));
  // Ubuntu Pro's archives (`UbuntuESM`, `UbuntuESMApps`) are the distro's builds, with its support.
  const distro =
    ubuntu ||
    origin === 'Debian' ||
    origin.startsWith('UbuntuESM') ||
    (release === undefined && DEBIAN_HOST.test(host));
  if (!distro) return 'upstream';
  const component = release?.['c'] ?? suite.split('/')[1] ?? '';
  return ubuntu && COMMUNITY.has(component) ? 'distroUniverse' : 'distro';
}

/** The installed version's origin from its sources: `unknown` when only dpkg's status lists it (installed by hand). */
export function aptOrigin(
  sources: readonly string[],
  releases: ReadonlyMap<string, Record<string, string>>,
): MonitorEolOrigin {
  const found = new Set(sources.map((source) => sourceOrigin(source, releases.get(source))));
  return ORDER.find((origin) => found.has(origin)) ?? 'unknown';
}

/** An rpm package's origin from its Vendor: AlmaLinux's, Rocky's and Red Hat's own builds are the distro's. */
export function rpmOrigin(vendor: string): MonitorEolOrigin {
  if (/^(?:AlmaLinux|Rocky Enterprise Software Foundation|Red Hat, Inc\.)/.test(vendor)) return 'distro';
  if (/nodesource/i.test(vendor)) return 'nodesource';
  if (/^nginx\b/i.test(vendor)) return 'nginxOrg';
  return vendor === '' || vendor === '(none)' ? 'unknown' : 'upstream';
}

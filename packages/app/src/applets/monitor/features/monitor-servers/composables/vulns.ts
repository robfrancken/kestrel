import type { MonitorLocation, MonitorVulnFinding } from '@suite/contracts';

// The Security tab's pure rules for a finding (monitor applet design §4.6 step 9, §5.3): the words for how its fix
// arrives, the sentence and action its page offers, the distro whose rating set its severity, and the command to copy
// for a dependency. A package's name and version come from a lockfile on a server: a command is offered only when both
// match their ecosystem's own pattern, so nothing copied can carry shell syntax.

/** The row's fix chip: `monitor.vulns.fix.<key>`, with the fixed version. */
export function fixChip(finding: MonitorVulnFinding): { key: string; version: string } {
  const version = finding.fixedVersion ?? '';
  if (finding.fixRoute !== null) return { key: finding.fixRoute, version };
  return { key: finding.fixedVersion === null ? 'none' : 'fixedIn', version };
}

/** How the finding's page says the fix arrives: `monitor.vulns.route.<key>`. */
export function routeOf(finding: MonitorVulnFinding): string {
  if (finding.fixRoute !== null) return finding.fixRoute;
  if (finding.fixedVersion === null) return 'none';
  return finding.scope === 'os' ? 'fixedIn' : 'update';
}

/** The distro an OS package's ecosystem names (`Ubuntu:24.04:LTS` → Ubuntu), for "Ubuntu: high". */
export const distroOf = (ecosystem: string): string => ecosystem.split(':')[0] ?? ecosystem;

/** Where the package was found: `monitor.vulns.where.<kind>`, with the app and file. */
export function whereOf(location: MonitorLocation): { key: string; app: string; file: string; dev: boolean } {
  if (location.kind === 'os') return { key: 'os', app: '', file: '', dev: false };
  return {
    key: location.kind,
    app: location.kind === 'release' ? location.app : '',
    file: location.file,
    dev: location.dev,
  };
}

const COMPOSER_NAME = /^[a-z0-9](?:[_.-]?[a-z0-9]+)*\/[a-z0-9](?:(?:[_.]|-{1,2})?[a-z0-9]+)*$/;
const NPM_NAME = /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+~-]{0,63}$/;

/** The command that updates a dependency to its fixed version, or null when none is safe to offer. */
export function updateCommand(finding: MonitorVulnFinding): string | null {
  const { ecosystem, name } = finding.package;
  const fixed = finding.fixedVersion;
  if (finding.scope === 'os' || fixed === null || !VERSION.test(fixed)) return null;
  if (ecosystem === 'Packagist' && COMPOSER_NAME.test(name))
    return `composer update ${name} --with-dependencies`;
  if (ecosystem === 'npm' && NPM_NAME.test(name)) return `npm install ${name}@${fixed}`;
  return null;
}

import {
  MONITOR_EOL_ITEMS_MAX,
  MONITOR_EOL_ORIGINS,
  MONITOR_EOL_PRODUCTS,
  type MonitorEolOrigin,
  type MonitorEolProduct,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';
import { z } from 'zod';

import { OS_RELEASE_VALUE, unquote } from '#core/servers/probe';
import { withDeadline } from '#core/servers/read';
import { framedLines } from '#core/servers/frame';
import { newMarker, runRemote } from '#core/servers/remote';
import { shellQuote } from '#core/util/shell-quote';
import { aptOrigin, installedSources, releaseFields, rpmOrigin } from './origin';
import { EOL_OS_PRODUCTS, EOL_VERSION } from './releases';

// What a Server runs, for end of life (monitor applet design §4.7): the OS release from /etc/os-release; PHP, Node,
// nginx, MySQL, MariaDB, PostgreSQL and Redis as dpkg or rpm has them installed, each with where it came from
// (`apt-cache policy`, or rpm's Vendor); and `node` and `nginx` on PATH, which may be built outside the package
// manager. One read-only bash script, as the probe's: it inserts nothing but a random marker and fixed package
// patterns, each shellQuote'd; the package names it passes on come from dpkg's own list and match a fixed pattern
// first. Every line is `\x1e<marker>\x1f<key>\x1f<field>…`, control characters stripped and cut on the server, then
// matched here against fixed patterns: nothing of it is shown but the versions it yields.

export const EOL_READ_HEADER = '# end-of-life read (read-only)';
const TIMEOUT_MS = 60_000;
const COMMAND_TIMEOUT_SECONDS = 10;
const OUTPUT_MAX_BYTES = 512 * 1024;
/** `apt-cache policy <packages>` prints a dozen lines a package; `apt-cache policy` three a source. */
const POLICY_LINES = 1000;
const RELEASE_LINES = 4000;

/** dpkg-query's patterns: dpkg matches each itself (`php8.3-common`, `postgresql-16`, `mysql-server-8.0`). */
const DPKG_PATTERNS = [
  'php*-common',
  'nodejs',
  'nginx',
  'mysql-server*',
  'mysql-community-server',
  'mariadb-server*',
  'postgresql-[0-9]*',
  'redis-server',
];
/** rpm's package names on AlmaLinux and Rocky Linux, and their products. */
const RPM_PACKAGES: Readonly<Record<string, MonitorEolProduct>> = {
  'php-common': 'php',
  nodejs: 'nodejs',
  nginx: 'nginx',
  'mysql-server': 'mysql',
  'mariadb-server': 'mariadb',
  'postgresql-server': 'postgresql',
  redis: 'redis',
};
/**
 * `apt-cache policy`'s package files, each with its Release line: `<uri> <suite> <arch> Packages<TAB><fields>`. The
 * monitor's inventory sends the same (its OS packages' origins, §4.15).
 */
export const RELEASE_AWK =
  '/^ *-?[0-9]+ /{ sub(/^ *-?[0-9]+ /, ""); s = $0; next } ' +
  '/^ +release /{ sub(/^ +release /, ""); if (s != "") print s "\\t" $0; s = "" }';

/** A product as installed: its upstream version (`8.3.6` of `8.3.6-0ubuntu0.24.04.3`) and where it came from. */
export interface InstalledProduct {
  product: MonitorEolProduct;
  version: string;
  origin: MonitorEolOrigin;
}

/** The OS release (origin `distro`), and the runtimes and services on it. */
export interface EolRead {
  os: InstalledProduct | null;
  installed: InstalledProduct[];
}

const InstalledProductSchema = z.object({
  product: z.enum(MONITOR_EOL_PRODUCTS),
  version: z.string().regex(EOL_VERSION),
  origin: z.enum(MONITOR_EOL_ORIGINS),
});

/** An EolRead kept as JSON (monitor.db's facts), checked again when it is read back. */
export const EolReadSchema = z.object({
  os: InstalledProductSchema.nullable(),
  installed: z.array(InstalledProductSchema).max(MONITOR_EOL_ITEMS_MAX - 1),
});

/** The read-only script. `marker` is 32 hex characters. */
export function eolReadScript(marker: string): string {
  const patterns = DPKG_PATTERNS.map((pattern) => shellQuote(pattern)).join(' ');
  const rpms = Object.keys(RPM_PACKAGES)
    .map((name) => shellQuote(name))
    .join(' ');
  return [
    EOL_READ_HEADER,
    `K=${shellQuote(marker)}`,
    'export LC_ALL=C',
    'PATH="$PATH:/usr/local/sbin:/usr/sbin:/sbin"',
    "P='^[a-z0-9][a-z0-9.+-]{0,99}$'",
    `say() { local IFS=$'\\037'; printf '\\036%s\\037%s\\n' "$K" "$*"; }`,
    // Control characters gone, a tab kept to split on, so no field can frame another.
    `strip() { tr -d '\\000-\\010\\013-\\037\\177'; }`,
    `t() { if command -v timeout >/dev/null 2>&1; then timeout ${COMMAND_TIMEOUT_SECONDS} "$@"; else "$@"; fi; }`,
    OS_RELEASE_VALUE,
    'if [ -r /etc/os-release ]; then',
    '  i=$(os_value ID | strip)',
    '  v=$(os_value VERSION_ID | strip)',
    '  say os "${i:0:64}" "${v:0:64}"',
    'fi',
    // bin <name> <command…>: the first line a runtime on PATH prints about its version (nginx prints it to stderr).
    'bin() { local n=$1 l; shift; if command -v "$1" >/dev/null 2>&1; then ' +
      'l=$(t "$@" 2>&1 </dev/null | head -n 1 | strip); say bin "$n" "${l:0:128}"; fi; }',
    'bin node node --version',
    'bin nginx nginx -v',
    'if command -v dpkg-query >/dev/null 2>&1; then',
    '  n=()',
    "  while IFS=$'\\t' read -r s p v; do",
    '    if [[ "$s" == ii* && "$p" =~ $P ]]; then say deb "$p" "${v:0:128}"; n+=("$p"); fi',
    `  done < <(dpkg-query -W -f='\${db:Status-Abbrev}\\t\${Package}\\t\${Version}\\n' ${patterns} 2>/dev/null | strip)`,
    '  if [ ${#n[@]} -gt 0 ]; then',
    `    t apt-cache policy "\${n[@]}" 2>/dev/null | head -n ${POLICY_LINES} | strip | ` +
      'while IFS= read -r l; do say pol "${l:0:512}"; done',
    `    t apt-cache policy 2>/dev/null | head -n ${RELEASE_LINES} | strip | awk '${RELEASE_AWK}' | ` +
      `while IFS=$'\\t' read -r s r; do say rel "\${s:0:512}" "\${r:0:512}"; done`,
    '  fi',
    'elif command -v rpm >/dev/null 2>&1; then',
    `  t rpm -q --qf '%{NAME}\\t%{VERSION}\\t%{VENDOR}\\n' ${rpms} 2>/dev/null | strip | ` +
      "while IFS=$'\\t' read -r p v d; do",
    '    if [[ "$p" =~ $P ]]; then say rpm "$p" "${v:0:128}" "${d:0:128}"; fi',
    '  done',
    'fi',
    'true',
  ].join('\n');
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/g;
const UPSTREAM = /^(?:\d{1,9}:)?(\d{1,6}(?:\.\d{1,6}){0,3})/;

/** A package's upstream version: no epoch, no Debian or distro revision (`1:10.11.8-0ubuntu0.24.04.1` is `10.11.8`). */
export const upstreamVersion = (version: string): string | null => UPSTREAM.exec(version)?.[1] ?? null;

/** What `node --version` and `nginx -v` print: `v22.11.0`, `nginx version: nginx/1.24.0 (Ubuntu)`. */
const BINARIES: Readonly<Record<string, { product: MonitorEolProduct; pattern: RegExp }>> = {
  node: { product: 'nodejs', pattern: /^v(\d{1,6}(?:\.\d{1,6}){0,3})$/ },
  nginx: { product: 'nginx', pattern: /nginx\/(\d{1,6}(?:\.\d{1,6}){0,3})/ },
};

/** The dpkg packages that stand for a product: every PHP and PostgreSQL, one MySQL, MariaDB, Node, nginx and Redis. */
function debProducts(names: readonly string[]): [string, MonitorEolProduct][] {
  const chosen: [string, MonitorEolProduct][] = [];
  for (const name of names) {
    if (/^php\d{1,2}\.\d{1,2}-common$/.test(name)) chosen.push([name, 'php']);
    else if (/^postgresql-\d{1,2}(?:\.\d{1,2})?$/.test(name)) chosen.push([name, 'postgresql']);
  }
  const first = (product: MonitorEolProduct, ...tests: ((name: string) => boolean)[]): void => {
    for (const test of tests) {
      const name = names.find(test);
      if (name !== undefined) return void chosen.push([name, product]);
    }
  };
  first('nodejs', (name) => name === 'nodejs');
  first('nginx', (name) => name === 'nginx');
  first(
    'mysql',
    (name) => name === 'mysql-community-server',
    (name) => name === 'mysql-server',
    (name) => /^mysql-server-\d{1,2}\.\d{1,2}$/.test(name),
  );
  first(
    'mariadb',
    (name) => name === 'mariadb-server',
    (name) => /^mariadb-server-\d{1,2}(?:\.\d{1,2})?$/.test(name),
  );
  first('redis', (name) => name === 'redis-server');
  return chosen;
}

/** The read's output as an EolRead: a product it can't tell the version of is left out. */
export function parseEolRead(output: string, marker: string): EolRead {
  const rows = new Map<string, string[][]>();
  for (const [key = '', ...fields] of framedLines(output, marker)) {
    const clean = fields.map((field) => field.replace(CONTROL, ''));
    const found = rows.get(key);
    if (found) found.push(clean);
    else rows.set(key, [clean]);
  }
  const rowsOf = (key: string): string[][] => rows.get(key) ?? [];

  const [id = '', release = ''] = rowsOf('os')[0] ?? [];
  // Own keys only, for each name the server sends (security review: `constructor`).
  const osId = unquote(id);
  const osProduct = Object.hasOwn(EOL_OS_PRODUCTS, osId) ? EOL_OS_PRODUCTS[osId] : undefined;
  const osVersion = unquote(release);
  const os: InstalledProduct | null =
    osProduct !== undefined && EOL_VERSION.test(osVersion)
      ? { product: osProduct, version: osVersion, origin: 'distro' }
      : null;

  const installed: InstalledProduct[] = [];
  const add = (item: InstalledProduct): void => {
    const same = (other: InstalledProduct): boolean =>
      other.product === item.product && other.version === item.version && other.origin === item.origin;
    if (!installed.some(same)) installed.push(item);
  };

  const deb = new Map(rowsOf('deb').map(([name = '', version = '']) => [name, upstreamVersion(version)]));
  if (deb.size > 0) {
    const sources = installedSources(rowsOf('pol').map(([line = '']) => line));
    const releases = new Map(
      rowsOf('rel').map(([source = '', fields = '']) => [source, releaseFields(fields)]),
    );
    for (const [name, product] of debProducts([...deb.keys()])) {
      const version = deb.get(name);
      if (version) add({ product, version, origin: aptOrigin(sources.get(name) ?? [], releases) });
    }
  }
  for (const [name = '', version = '', vendor = ''] of rowsOf('rpm')) {
    const product = Object.hasOwn(RPM_PACKAGES, name) ? RPM_PACKAGES[name] : undefined;
    const upstream = upstreamVersion(version);
    if (product !== undefined && upstream !== null)
      add({ product, version: upstream, origin: rpmOrigin(vendor) });
  }
  // A runtime on PATH that no package installed (or another version than the package's) was built or unpacked by
  // hand: it follows upstream.
  for (const [name = '', line = ''] of rowsOf('bin')) {
    const binary = Object.hasOwn(BINARIES, name) ? BINARIES[name] : undefined;
    const version = binary?.pattern.exec(line)?.[1];
    if (binary === undefined || version === undefined) continue;
    if (!installed.some((item) => item.product === binary.product && item.version === version))
      add({ product: binary.product, version, origin: 'upstream' });
  }
  return { os, installed: installed.slice(0, MONITOR_EOL_ITEMS_MAX - 1) };
}

/**
 * Reads what the Server runs, over `session`: TOOL_FAILED (never the server's stderr) when the script fails, TIMEOUT
 * past a minute, CANCELLED when `signal` aborts.
 */
export async function readEol(session: SshSession, signal?: AbortSignal): Promise<EolRead> {
  const marker = newMarker();
  const output = await withDeadline({ name: 'version read', timeoutMs: TIMEOUT_MS }, signal, (stop) =>
    runRemote(session, eolReadScript(marker), 'read the installed versions', {
      signal: stop,
      maxOutputBytes: OUTPUT_MAX_BYTES,
    }),
  );
  return parseEolRead(output, marker);
}

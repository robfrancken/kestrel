import type { SshSession } from '@suite/ssh';

import { readAudit, type AuditRead } from '#core/servers/audit';
import { readFirewall, type FirewallRead } from '#core/servers/firewall-read';
import type { RootReads } from '#core/servers/root-reads';
import { withDeadline } from '#core/servers/read';
import { newMarker, runRemote } from '#core/servers/remote';
import { shellQuote } from '#core/util/shell-quote';
import { nginxServers, type ServerBlock } from './discover';
import { Framed } from './frame';
import { HOST_PATTERN, isPlainAbsolute, isPlainPath } from './values';

// The hardening read (monitor applet design §4.8, MON-26, MON-27; WP 16.13): the shared audit's reads
// (servers/audit.ts, without its update simulation: the updates check has its own) and ufw's (servers/firewall-read.ts,
// as root), then two read-only scripts of this applet's.
//
// - The first reads fixed things: whether ufw is installed, whether the clock is synchronised, each PHP-FPM's
//   display_errors, nginx's files (nginx.conf, conf.d, sites-enabled, snippets and Certbot's options), and Certbot's
//   renewal timer.
// - The second reads what the first and the server-apps seam named, each value checked against its pattern here and
//   inserted as a shellQuote'd array: each app's `.env`, where an awk ON THE SERVER prints only APP_ENV's value when it
//   is production, staging, local or testing (else `other`) and whether APP_DEBUG is on, so no `.env` value crosses
//   (DEPLOY-14, decision 5); its mode; whether a web root holds `.git` and nginx serves it (curl to the server itself,
//   never from {brand}); and each certificate file nginx names, through `openssl x509`.
//
// What needs root runs through `sudo -n --`, one fixed argv at a time, or not at all: a certificate only under
// /etc/letsencrypt, /etc/ssl or /etc/nginx (openssl prints a certificate's fields, never a key's). Through the monitor
// login's read helper (WP 16.14), the audit's and ufw's root reads run by its subcommands, and a certificate only root
// can read stays unread: the helper reads no certificates. An `.env` is read
// only as the login: its path is the user's (§4.17), so one the login can't read is unread.
// Every line is framed with a fresh marker, stripped of control characters and cut on the server.

export const HARDENING_HEADER = '# hardening read (read-only)';
export const HARDENING_APPS_HEADER = '# hardening apps read (read-only)';
const TIMEOUT_MS = 30_000;
const FIREWALL_TIMEOUT_MS = 30_000;
const OUTPUT_MAX_BYTES = 4 * 1024 * 1024;
const COMMAND_SECONDS = 5;
const NGINX_FILES = [
  '/etc/nginx/nginx.conf',
  '/etc/nginx/conf.d/*.conf',
  '/etc/nginx/sites-enabled/*',
  '/etc/nginx/snippets/*.conf',
  '/etc/letsencrypt/options-ssl-nginx.conf',
];
const NGINX_LINES = 5000;
/** Certbot's renewal timers: the Debian package's, and the snap's. */
const TIMERS = { certbot: 'certbot', snap: 'snap.certbot.renew' } as const;
const APPS_MAX = 20;
const ROOTS_MAX = 50;
const CERTIFICATES_MAX = 200;
/** Where a certificate root may read lives: root's own folders, never a path an app's user could plant a link in. */
const ROOT_CERTIFICATES = /^\/etc\/(?:letsencrypt|ssl|nginx)\//;
const DISPLAY_ON: ReadonlySet<string> = new Set(['on', '1', 'true', 'yes', 'stdout', 'stderr']);

/**
 * Prints `<APP_ENV> <APP_DEBUG>`: APP_ENV only when it is one of four words (else `other`, or `none` unset), APP_DEBUG
 * as `true` or `false`; the first assignment of each counts, as phpdotenv reads it.
 */
export const ENV_AWK = [
  'function value(s) { sub(/^[^=]*=[ \\t]*/, "", s); sub(/[ \\t]+#.*$/, "", s); sub(/[ \\t\\r]+$/, "", s);',
  '  gsub(/^["\']|["\']$/, "", s); return s }',
  'BEGIN { e = "none"; d = "false" }',
  '!se && /^[ \\t]*(export[ \\t]+)?APP_ENV[ \\t]*=/ { se = 1; v = value($0);',
  '  e = (v == "production" || v == "staging" || v == "local" || v == "testing") ? v : "other" }',
  '!sd && /^[ \\t]*(export[ \\t]+)?APP_DEBUG[ \\t]*=/ { sd = 1; v = tolower(value($0));',
  '  d = (v == "true" || v == "1" || v == "(true)") ? "true" : "false" }',
  'END { print e " " d }',
].join('\n');

const PRELUDE = (marker: string, root: RootReads | null): string[] => [
  `K=${shellQuote(marker)}`,
  'export LC_ALL=C',
  'PATH="$PATH:/usr/local/sbin:/usr/sbin:/sbin"',
  'shopt -s nullglob',
  `say() { local IFS=$'\\037'; printf '\\036%s\\037%s\\n' "$K" "$*"; }`,
  // One line of a value with no control character; strip keeps tabs and newlines, to split on.
  `line() { head -c 512 | head -n 1 | tr -d '\\000-\\037\\177'; }`,
  `strip() { tr -d '\\000-\\010\\013-\\037\\177'; }`,
  'tm() { command -v timeout >/dev/null 2>&1; }',
  `t() { if tm; then timeout ${COMMAND_SECONDS} "$@"; else "$@"; fi; }`,
  root === 'sudo'
    ? 'r() { sudo -n -- "$@" </dev/null; }'
    : root === 'root'
      ? 'r() { "$@" </dev/null; }'
      : 'r() { return 1; }',
  `rt() { if tm; then r timeout ${COMMAND_SECONDS} "$@"; else r "$@"; fi; }`,
];

/** The first script: fixed reads only; it inserts nothing but its marker and fixed paths. */
export function hardeningScript(marker: string, root: RootReads | null): string {
  return [
    HARDENING_HEADER,
    ...PRELUDE(marker, root),
    "P='^/[A-Za-z0-9._/@+-]{1,1023}$'",
    'if command -v ufw >/dev/null 2>&1; then say ufw yes; fi',
    'say ntp "$(t timedatectl show -p NTPSynchronized --value 2>/dev/null | line)"',
    'for f in /etc/php/*/fpm/php.ini; do v=${f#/etc/php/}; v=${v%%/*}; [[ $v =~ ^[0-9]{1,2}\\.[0-9]{1,2}$ ]] || continue',
    '  if [ -r "$f" ]; then say php "$v" "$(sed -n \'s/^[[:space:]]*display_errors[[:space:]]*=[[:space:]]*//p\' "$f" | tail -n 1 | line)";',
    '  else say php "$v" \'?\'; fi',
    'done',
    'n=0',
    `for f in ${NGINX_FILES.join(' ')}; do [[ $f =~ $P ]] && [ -f "$f" ] && [ -r "$f" ] || continue`,
    `  while IFS= read -r l; do n=$((n + 1)); [ "$n" -le ${NGINX_LINES} ] || break 2; say ngx "$f" "\${l:0:512}"; done < <(strip < "$f"; echo)`,
    'done',
    ...Object.entries(TIMERS).map(
      ([id, unit]) =>
        `if [ "$(t systemctl show -p LoadState --value ${shellQuote(`${unit}.timer`)} 2>/dev/null | line)" = loaded ]; then ` +
        `say timer ${shellQuote(id)} "$(t systemctl show --timestamp=unix -p LastTriggerUSec --value ${shellQuote(`${unit}.timer`)} 2>/dev/null | line)" ` +
        `"$(t systemctl show -p Result --value ${shellQuote(`${unit}.service`)} 2>/dev/null | line)"; fi`,
    ),
    'true',
  ].join('\n');
}

/** What the second script reads, each value already checked against its pattern. */
export interface HardeningPlan {
  envs: string[];
  /** A web root, the name nginx serves it under, and whether over TLS. */
  roots: { root: string; name: string; tls: boolean }[];
  /** A certificate file, and whether root may read it. */
  certificates: { path: string; root: boolean }[];
}

const array = (name: string, values: readonly string[]): string =>
  `${name}=(${values.map((value) => shellQuote(value)).join(' ')})`;

/** The second script: the plan's values as shellQuote'd arrays, read only as arguments. */
export function hardeningAppsScript(marker: string, root: RootReads | null, plan: HardeningPlan): string {
  return [
    HARDENING_APPS_HEADER,
    ...PRELUDE(marker, root),
    `A=${shellQuote(ENV_AWK)}`,
    array('E', plan.envs),
    array(
      'W',
      plan.roots.flatMap(({ root: path, name, tls }) => [path, name, tls ? 'https' : 'http']),
    ),
    array(
      'C',
      plan.certificates.flatMap(({ path, root: asRoot }) => [path, asRoot ? 'root' : 'login']),
    ),
    // An .env only as the login: its path is the user's (deploy's project file, or nginx's root), never read as root.
    'for f in "${E[@]}"; do if [ ! -e "$f" ]; then say env "$f" absent; continue; fi',
    '  m=$(stat -c %a -- "$f" 2>/dev/null | line)',
    '  if [ -r "$f" ]; then o=$(t awk "$A" "$f" 2>/dev/null | line); else o=unread; fi',
    '  say env "$f" "$m" "${o:-unread}"',
    'done',
    'c=no; if command -v curl >/dev/null 2>&1; then c=yes; fi',
    'i=0; while [ "$i" -lt "${#W[@]}" ]; do x=${W[i]}; n=${W[i+1]}; s=${W[i+2]}; i=$((i + 3))',
    '  [ -e "$x/.git" ] || continue',
    '  if [ "$c" = no ]; then say git "$x" nocurl; continue; fi',
    '  if [ "$s" = https ]; then p=443; else p=80; fi',
    `  say git "$x" "$(t curl -ks -o /dev/null -m 4 -w '%{http_code}' --resolve "$n:$p:127.0.0.1" -- "$s://$n/.git/HEAD" 2>/dev/null | line)"`,
    'done',
    'i=0; while [ "$i" -lt "${#C[@]}" ]; do f=${C[i]}; w=${C[i+1]}; i=$((i + 2)); o=\'\'',
    '  x=(openssl x509 -in "$f" -noout -enddate -issuer -nameopt RFC2253 -ext subjectAltName)',
    '  if [ -r "$f" ]; then o=$(t "${x[@]}" 2>/dev/null); elif [ "$w" = root ]; then o=$(rt "${x[@]}" 2>/dev/null); fi',
    '  if [ -z "$o" ]; then say cert "$f" unreadable; continue; fi',
    '  printf \'%s\\n\' "$o" | strip | head -n 8 | while IFS= read -r l; do say cert "$f" "${l:0:4096}"; done',
    'done',
    'true',
  ].join('\n');
}

/** Certbot's renewal timer: when it last ran (null: never, or unread), and whether that run worked. */
export interface RenewalTimer {
  timer: 'certbot' | 'snap';
  lastRunAt: string | null;
  ok: boolean | null;
}

export interface HardeningFacts {
  ufw: boolean;
  /** null: timedatectl said nothing. */
  ntp: boolean | null;
  /** Each PHP-FPM's display_errors; null when its php.ini couldn't be read. */
  php: { version: string; displayErrors: boolean | null }[];
  /** nginx's files the login could read, by path. */
  nginx: Map<string, string>;
  servers: ServerBlock[];
  timers: RenewalTimer[];
}

/** The first script's output. */
export function parseHardeningFacts(output: string, marker: string): HardeningFacts {
  const framed = new Framed(output, marker);
  const nginx = new Map<string, string[]>();
  for (const [file = '', text = ''] of framed.rows('ngx')) {
    if (!isPlainAbsolute(file)) continue;
    const lines = nginx.get(file) ?? [];
    lines.push(text);
    nginx.set(file, lines);
  }
  const texts = new Map([...nginx].map(([file, lines]) => [file, lines.join('\n')]));
  const ntp = framed.value('ntp');
  const timers: RenewalTimer[] = [];
  for (const [id = '', last = '', result = ''] of framed.rows('timer')) {
    if (id !== 'certbot' && id !== 'snap') continue;
    const seconds = /^@(\d{1,12})$/.exec(last)?.[1];
    const lastRunAt = seconds === undefined ? null : new Date(Number(seconds) * 1000).toISOString();
    timers.push({ timer: id, lastRunAt, ok: lastRunAt === null ? null : result === 'success' });
  }
  return {
    ufw: framed.value('ufw') === 'yes',
    ntp: ntp === 'yes' ? true : ntp === 'no' ? false : null,
    php: framed
      .rows('php')
      .filter(([version = '']) => /^\d{1,2}\.\d{1,2}$/.test(version))
      .map(([version = '', value = '']) => ({
        version,
        displayErrors:
          value === '?'
            ? null
            : DISPLAY_ON.has(
                value
                  .replace(/\s*;.*$/, '')
                  .replace(/^"|"$/g, '')
                  .toLowerCase(),
              ),
      })),
    nginx: texts,
    // conf.d and sites-enabled hold the server blocks; nginx.conf may too.
    servers: [...texts]
      .filter(([file]) => !file.startsWith('/etc/nginx/snippets/') && !file.startsWith('/etc/letsencrypt/'))
      .flatMap(([, text]) => nginxServers(text)),
    timers,
  };
}

/** An app on the Server, for the per-app checks: its `.env` and how its findings name it. */
export interface HardeningApp {
  /** The deploy path (or the folder nginx's root sits in). */
  path: string;
  envFile: string;
  /** The folder's name: a finding's subject. */
  name: string;
  target: { projectId: string; environmentKey: string } | null;
}

/** The second script's plan: the apps' `.env`s, nginx's web roots and certificate files, each checked first. */
export function hardeningPlan(facts: HardeningFacts, apps: readonly HardeningApp[]): HardeningPlan {
  const appPaths = apps.map((app) => app.path);
  const envs = apps
    .map((app) => app.envFile)
    .filter((file) => file.endsWith('/.env') && isPlainPath(file, appPaths))
    .slice(0, APPS_MAX);
  const roots: HardeningPlan['roots'] = [];
  const certificates: HardeningPlan['certificates'] = [];
  for (const server of facts.servers) {
    const name = server.names.find((host) => HOST_PATTERN.test(host) && !host.startsWith('*'));
    for (const root of server.roots)
      if (name !== undefined && isPlainPath(root, appPaths) && !roots.some((r) => r.root === root))
        roots.push({ root, name, tls: server.tls });
    for (const path of server.certificates)
      if (isPlainAbsolute(path) && !certificates.some((c) => c.path === path))
        certificates.push({ path, root: ROOT_CERTIFICATES.test(path) });
  }
  return { envs, roots: roots.slice(0, ROOTS_MAX), certificates: certificates.slice(0, CERTIFICATES_MAX) };
}

/** An app's `.env` as the Server saw it: absent, or its mode and the two facts (null: unread). */
export interface EnvFacts {
  exists: boolean;
  mode: string | null;
  appEnv: 'production' | 'staging' | 'local' | 'testing' | 'other' | 'none' | null;
  debug: boolean | null;
}

export interface HardeningAppsRead {
  envs: Map<string, EnvFacts>;
  /** Each web root holding `.git`: the status nginx answered for `.git/HEAD`, or null without curl. */
  git: Map<string, string | null>;
  /** Each certificate file's `openssl x509` lines, or null when it couldn't be read. */
  certificates: Map<string, string[] | null>;
}

const ENV_OUTPUT = /^(production|staging|local|testing|other|none) (true|false)$/;

/** The second script's output. */
export function parseHardeningApps(output: string, marker: string, plan: HardeningPlan): HardeningAppsRead {
  const framed = new Framed(output, marker);
  const envs = new Map<string, EnvFacts>();
  for (const [path = '', mode = '', out = ''] of framed.rows('env')) {
    if (!plan.envs.includes(path) || envs.has(path)) continue;
    if (mode === 'absent') {
      envs.set(path, { exists: false, mode: null, appEnv: null, debug: null });
      continue;
    }
    const facts = ENV_OUTPUT.exec(out);
    envs.set(path, {
      exists: true,
      mode: /^[0-7]{3,4}$/.test(mode) ? mode : null,
      appEnv: (facts?.[1] as EnvFacts['appEnv'] | undefined) ?? null,
      debug: facts ? facts[2] === 'true' : null,
    });
  }
  const git = new Map<string, string | null>();
  for (const [root = '', status = ''] of framed.rows('git'))
    if (plan.roots.some((r) => r.root === root)) git.set(root, /^\d{3}$/.test(status) ? status : null);
  const certificates = new Map<string, string[] | null>();
  for (const [path = '', text = ''] of framed.rows('cert')) {
    if (!plan.certificates.some((c) => c.path === path)) continue;
    if (text === 'unreadable') certificates.set(path, null);
    else certificates.set(path, [...(certificates.get(path) ?? []), text]);
  }
  return { envs, git, certificates };
}

/** One of the scripts, framed with a fresh marker, within its deadline. */
async function run(
  session: SshSession,
  script: (marker: string) => string,
  signal?: AbortSignal,
): Promise<{ output: string; marker: string }> {
  const marker = newMarker();
  const output = await withDeadline({ name: 'hardening read', timeoutMs: TIMEOUT_MS }, signal, (stop) =>
    runRemote(session, script(marker), 'read the hardening checks', {
      signal: stop,
      maxOutputBytes: OUTPUT_MAX_BYTES,
    }),
  );
  return { output, marker };
}

export interface HardeningRead {
  audit: AuditRead;
  facts: HardeningFacts;
  /** ufw as root read it; null without root, or without ufw. */
  firewall: FirewallRead | null;
  plan: HardeningPlan;
  apps: HardeningAppsRead;
}

/**
 * The hardening read over `session`, reading as root with `root`: TOOL_FAILED (never the server's stderr) when a script
 * fails, TIMEOUT past its deadline, CANCELLED when `signal` aborts.
 */
export async function readHardening(
  session: SshSession,
  root: RootReads | null,
  apps: readonly HardeningApp[],
  signal?: AbortSignal,
): Promise<HardeningRead> {
  const audit = await readAudit(session, root, signal, { updates: false });
  const first = await run(session, (marker) => hardeningScript(marker, root), signal);
  const facts = parseHardeningFacts(first.output, first.marker);
  const firewall =
    root !== null && facts.ufw
      ? await withDeadline({ name: 'firewall read', timeoutMs: FIREWALL_TIMEOUT_MS }, signal, (stop) =>
          readFirewall(session, root, stop),
        )
      : null;
  const plan = hardeningPlan(facts, apps);
  const second = await run(session, (marker) => hardeningAppsScript(marker, root, plan), signal);
  return { audit, facts, firewall, plan, apps: parseHardeningApps(second.output, second.marker, plan) };
}

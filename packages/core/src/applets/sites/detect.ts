import { existsSync } from 'node:fs';
import { lstat, readdir, stat } from 'node:fs/promises';
import path from 'node:path';

import type { SiteDetection, SiteProcess } from '@suite/contracts';
import { isLoopback } from '@suite/egress';

import type { CaptureHook } from '#core/capture/php/hook';
import { readTextNoFollow } from '#core/files/read';
import { envDatabase, field, parseEnv, readJsonObject, stringOrNull } from '#core/projects/detect';
import { isFolder } from '#core/projects/service';
import { packageManagerOf } from '#core/runtimes';
import type { LaunchPlan } from './supervisor';

// Local sites design §3.1 (SITES-1): what a folder is and how to serve it. Detection reads files only: it runs no
// project code, and of .env it keeps the database's driver, host and port, APP_URL, the queue driver and whether
// APP_KEY is set, never a username, password or the key itself (§4.9). A missing folder or a malformed file gives "unknown" and null facts, never an error.
// The folder's contents are the project's, so its files are read without following a link out of it (POSIX).

/** What detection found: the contract's SiteDetection less its process list, plus what the processes and checks need. */
export interface SiteFacts extends Omit<SiteDetection, 'processes' | 'managers'> {
  /** .env's APP_URL. */
  appUrl: string | null;
  /** .env's QUEUE_CONNECTION is set and isn't `sync`. */
  queue: boolean;
  /** .env's APP_KEY is set (§10.4): its value is never kept. */
  appKey: boolean;
  /** The package.json script a Node folder runs: `dev`, else `start`. */
  script: 'dev' | 'start' | null;
}

/** A detected process before placeholders are filled: `{php}`, `{pm}` and `{port}` in argv, `{port}` in env. */
export interface ProcessTemplate {
  key: string;
  argv: string[];
  enabled: boolean;
  takesPort: boolean;
  readiness: 'port' | 'spawned';
  /** How long port readiness may take before the process gets `notReady`; 0 for `spawned` readiness. */
  readyWithinMs: number;
  env: Record<string, string>;
}

const ENV_KEYS = ['APP_URL', 'QUEUE_CONNECTION', 'APP_KEY'] as const;
/** Files bigger than this are not project metadata. */
const MAX_FILE_BYTES = 1024 * 1024;

const readText = (file: string) => readTextNoFollow(file, MAX_FILE_BYTES);

/** Whether anything is at `file`: a link counts, though it is never read. */
export async function exists(file: string): Promise<boolean> {
  try {
    await lstat(file);
    return true;
  } catch {
    return false;
  }
}

async function isFile(file: string): Promise<boolean> {
  try {
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

async function entriesOf(root: string): Promise<string[]> {
  try {
    return await readdir(root);
  } catch {
    return [];
  }
}

/** The first line of a version file (`.nvmrc`, `.node-version`), or null. */
async function versionFile(file: string): Promise<string | null> {
  return stringOrNull((await readTextNoFollow(file, 1024))?.split(/\r?\n/)[0]?.trim());
}

/**
 * APP_URL without its user name and password, as the URL parser reads them (everything before the last `@`): it
 * reaches the renderer in the checks (§4.9). A value with credentials that doesn't parse is dropped.
 */
function withoutCredentials(url: string | null): string | null {
  if (url === null || !/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*@/i.test(url)) return url;
  try {
    const parsed = new URL(url);
    parsed.username = '';
    parsed.password = '';
    return parsed.href;
  } catch {
    return null;
  }
}

const dependsOn = (pkg: unknown, name: string): boolean =>
  field(pkg, 'dependencies', name) !== undefined || field(pkg, 'devDependencies', name) !== undefined;

/**
 * What a folder's file names, composer.json and package.json say of it: a Laravel app, its package manager (by
 * lockfile), and whether it uses Vite. A branch site's update reads the same from a commit (branches/commit.ts).
 */
export function appFacts(
  names: ReadonlySet<string>,
  composer: unknown,
  pkg: unknown,
): Pick<SiteFacts, 'laravel' | 'packageManager' | 'vite'> {
  return {
    laravel: names.has('artisan') && field(composer, 'require', 'laravel/framework') !== undefined,
    packageManager: pkg === null ? null : packageManagerOf([...names]),
    vite: stringOrNull(field(pkg, 'scripts', 'dev')) !== null && dependsOn(pkg, 'vite'),
  };
}

export async function detectSite(rootPath: string): Promise<SiteFacts> {
  const at = (...parts: string[]) => path.join(rootPath, ...parts);
  const [entries, composer, pkg, envText, database, envFile] = await Promise.all([
    entriesOf(rootPath),
    readJsonObject(at('composer.json'), readText),
    readJsonObject(at('package.json'), readText),
    readText(at('.env')),
    envDatabase(rootPath, readText),
    exists(at('.env')),
  ]);
  const names = new Set(entries);
  const scripts = {
    dev: stringOrNull(field(pkg, 'scripts', 'dev')),
    start: stringOrNull(field(pkg, 'scripts', 'start')),
  };
  const { laravel, packageManager, vite } = appFacts(names, composer, pkg);
  const [publicIndex, webIndex, publicDir, webDir] = await Promise.all([
    isFile(at('public', 'index.php')),
    isFile(at('web', 'index.php')),
    isFolder(at('public')),
    isFolder(at('web')),
  ]);
  const plainPhp =
    !names.has('artisan') &&
    (composer !== null || entries.some((name) => name.endsWith('.php')) || publicIndex || webIndex);
  const node = !laravel && !plainPhp && composer === null && (scripts.dev ?? scripts.start) !== null;
  const kind = laravel ? 'laravel' : plainPhp ? 'php' : node ? 'node' : 'unknown';
  const script = node ? (scripts.dev !== null ? 'dev' : 'start') : null;
  const env = envText === null ? {} : parseEnv(envText, ENV_KEYS);
  const queue = stringOrNull(env.QUEUE_CONNECTION);
  const [vendor, nodeModules, exampleEnv, nvmrc, nodeVersion] = await Promise.all([
    isFolder(at('vendor')),
    isFolder(at('node_modules')),
    isFile(at('.env.example')),
    versionFile(at('.nvmrc')),
    versionFile(at('.node-version')),
  ]);
  return {
    kind,
    docroot: laravel ? 'public' : plainPhp ? (publicDir ? 'public' : webDir ? 'web' : null) : null,
    laravel,
    phpConstraint: stringOrNull(field(composer, 'require', 'php')),
    nodeConstraint: nvmrc ?? nodeVersion ?? stringOrNull(field(pkg, 'engines', 'node')),
    packageManager,
    devScript: script === 'start' ? scripts.start : scripts.dev,
    vite,
    vendor,
    nodeModules,
    env: envFile ? 'present' : exampleEnv ? 'exampleOnly' : 'missing',
    database: database && {
      driver: database.driver,
      host: database.host,
      port: database.port,
      loopback: database.host !== null && isLoopback(database.host),
    },
    appUrl: withoutCredentials(stringOrNull(env.APP_URL)),
    queue: queue !== null && queue !== 'sync',
    appKey: stringOrNull(env.APP_KEY) !== null,
    script,
  };
}

/** PHP's built-in server serves one request at a time unless it may fork workers, which it can't on Windows (§3.1). */
const phpServerEnv = (platform: NodeJS.Platform): Record<string, string> =>
  platform === 'win32' ? {} : { PHP_CLI_SERVER_WORKERS: '4' };

const WEB_READY_MS = 30_000;
/** How long a port-taking process other than a PHP web server may take to answer (§5.1). */
export const DEV_READY_MS = 60_000;

/**
 * A dev script Vite runs itself, so it honours `--host`, `--port` and `--strictPort` (§3.1). `--host 127.0.0.1` keeps it
 * on loopback even when the project's config says `server.host: true`.
 */
const runsVite = (script: string | null): boolean =>
  script === 'vite' || (script?.startsWith('vite ') ?? false);

/** The default processes of §3.1 for what detection found, per kind, package manager and OS. */
export function processTemplates(facts: SiteFacts, platform: NodeJS.Platform): ProcessTemplate[] {
  const proc = (
    key: string,
    argv: string[],
    options: { enabled?: boolean; port?: boolean; readyWithinMs?: number; env?: Record<string, string> } = {},
  ): ProcessTemplate => ({
    key,
    argv,
    enabled: options.enabled ?? true,
    takesPort: options.port ?? false,
    readiness: options.port ? 'port' : 'spawned',
    readyWithinMs: options.port ? (options.readyWithinMs ?? DEV_READY_MS) : 0,
    env: options.env ?? {},
  });
  switch (facts.kind) {
    case 'laravel': {
      const list = [
        proc('web', ['{php}', 'artisan', 'serve', '--host=127.0.0.1', '--port={port}', '--no-interaction'], {
          port: true,
          readyWithinMs: WEB_READY_MS,
          env: phpServerEnv(platform),
        }),
      ];
      if (facts.vite) {
        const port = runsVite(facts.devScript);
        // npm passes a script's own arguments only after `--`; pnpm, yarn and bun take them directly.
        const dashes = (facts.packageManager ?? 'npm') === 'npm' ? ['--'] : [];
        const flags = port ? [...dashes, '--host', '127.0.0.1', '--port', '{port}', '--strictPort'] : [];
        list.push(proc('vite', ['{pm}', 'run', 'dev', ...flags], { port }));
      }
      list.push(proc('queue', ['{php}', 'artisan', 'queue:listen', '--tries=1'], { enabled: facts.queue }));
      list.push(proc('schedule', ['{php}', 'artisan', 'schedule:work'], { enabled: false }));
      return list;
    }
    case 'php':
      return [
        proc('web', ['{php}', '-S', '127.0.0.1:{port}', '-t', facts.docroot ?? '.'], {
          port: true,
          readyWithinMs: WEB_READY_MS,
          env: phpServerEnv(platform),
        }),
      ];
    case 'node':
      // HOST beside PORT: servers that read one usually read the other, and it keeps them on loopback.
      return [
        proc('dev', ['{pm}', 'run', facts.script ?? 'dev'], {
          port: true,
          env: { PORT: '{port}', HOST: '127.0.0.1' },
        }),
      ];
    case 'unknown':
      return [];
  }
}

/** Laravel's own router for PHP's built-in server: what `artisan serve` runs, unless the project has its own. */
const LARAVEL_SERVER = [
  'vendor',
  'laravel',
  'framework',
  'src',
  'Illuminate',
  'Foundation',
  'resources',
  'server.php',
];

/**
 * A launch plan with the capture hook (capture and snapshot design §4.3, Q2; WP 13.20c), only for a site whose capture
 * is `full`. `artisan serve` never passes `-d` to the `php -S` it starts, and drops PHP_INI_SCAN_DIR and
 * SUITE_CAPTURE_DIR from it wherever PHP fills $_ENV (no php.ini, as the managed builds run). So the detected Laravel
 * `web` process runs that child itself: `php -d auto_prepend_file=<prepend> -S 127.0.0.1:{port} <server.php>`, from
 * the public folder, which server.php reads from the working folder. Any other process whose program is `{php}` gets
 * the hook's ini folder through PHP_INI_SCAN_DIR, after the one it has (a leading separator keeps PHP's default). Both
 * get SUITE_CAPTURE_DIR. Argv only: nothing goes through a shell.
 */
export function withCaptureHook(
  plan: LaunchPlan,
  template: { key: string; origin: SiteProcess['origin']; argv: readonly string[] },
  facts: Pick<SiteFacts, 'kind' | 'docroot'>,
  root: string,
  hook: CaptureHook,
  platform: NodeJS.Platform,
  exists: (file: string) => boolean = existsSync,
): LaunchPlan {
  if (facts.kind !== 'laravel' || template.argv[0] !== '{php}') return plan;
  const spool = { SUITE_CAPTURE_DIR: hook.spoolDir };
  if (template.key === 'web' && template.origin === 'detected') {
    const own = path.join(root, 'server.php');
    return {
      ...plan,
      argv: [
        plan.argv[0] ?? '',
        '-d',
        // Quoted for PHP's ini reader: a Windows path with spaces, parentheses, `&` or `!` stays one value.
        `auto_prepend_file="${hook.prepend}"`,
        '-S',
        '127.0.0.1:{port}',
        exists(own) ? own : path.join(root, ...LARAVEL_SERVER),
      ],
      cwd: path.join(root, facts.docroot ?? 'public'),
      env: { ...plan.env, ...spool },
    };
  }
  const separator = platform === 'win32' ? ';' : ':';
  const scan = plan.env['PHP_INI_SCAN_DIR'] ?? plan.baseEnv['PHP_INI_SCAN_DIR'] ?? '';
  return { ...plan, env: { ...plan.env, PHP_INI_SCAN_DIR: `${scan}${separator}${hook.iniDir}`, ...spool } };
}

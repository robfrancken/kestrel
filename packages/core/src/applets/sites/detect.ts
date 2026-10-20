import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';

import type { SiteDetection } from '@suite/contracts';
import { isLoopback } from '@suite/egress';

import { envDatabase, field, parseEnv, readJsonObject, readSmall, stringOrNull } from '#core/projects/detect';
import { isFolder } from '#core/projects/service';
import { packageManagerOf } from '#core/runtimes';

// Local sites design §3.1 (SITES-1): what a folder is and how to serve it. Detection reads files only: it runs no
// project code, and of .env it keeps the database's driver, host and port, APP_URL and the queue driver, never a
// username or password (§4.9). A missing folder or a malformed file gives "unknown" and null facts, never an error.

/** What detection found: the contract's SiteDetection less its process list, plus what the processes and checks need. */
export interface SiteFacts extends Omit<SiteDetection, 'processes' | 'managers'> {
  /** .env's APP_URL. */
  appUrl: string | null;
  /** .env's QUEUE_CONNECTION is set and isn't `sync`. */
  queue: boolean;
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

const ENV_KEYS = ['APP_URL', 'QUEUE_CONNECTION'] as const;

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
  return stringOrNull((await readSmall(file, 1024))?.split(/\r?\n/)[0]?.trim());
}

/** A URL without its user name and password: APP_URL reaches the renderer in the checks (§4.9). */
const withoutCredentials = (url: string | null): string | null =>
  url?.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/?#@\s]*@/i, '$1') ?? null;

const dependsOn = (pkg: unknown, name: string): boolean =>
  field(pkg, 'dependencies', name) !== undefined || field(pkg, 'devDependencies', name) !== undefined;

export async function detectSite(rootPath: string): Promise<SiteFacts> {
  const at = (...parts: string[]) => path.join(rootPath, ...parts);
  const [entries, composer, pkg, envText, database] = await Promise.all([
    entriesOf(rootPath),
    readJsonObject(at('composer.json')),
    readJsonObject(at('package.json')),
    readSmall(at('.env')),
    envDatabase(rootPath),
  ]);
  const names = new Set(entries);
  const scripts = {
    dev: stringOrNull(field(pkg, 'scripts', 'dev')),
    start: stringOrNull(field(pkg, 'scripts', 'start')),
  };
  const laravel = names.has('artisan') && field(composer, 'require', 'laravel/framework') !== undefined;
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
    packageManager: pkg === null ? null : packageManagerOf(entries),
    devScript: script === 'start' ? scripts.start : scripts.dev,
    vite: scripts.dev !== null && dependsOn(pkg, 'vite'),
    vendor,
    nodeModules,
    env: envText !== null ? 'present' : exampleEnv ? 'exampleOnly' : 'missing',
    database: database && {
      driver: database.driver,
      host: database.host,
      port: database.port,
      loopback: database.host !== null && isLoopback(database.host),
    },
    appUrl: withoutCredentials(stringOrNull(env.APP_URL)),
    queue: queue !== null && queue !== 'sync',
    script,
  };
}

/** PHP's built-in server serves one request at a time unless it may fork workers, which it can't on Windows (§3.1). */
const phpServerEnv = (platform: NodeJS.Platform): Record<string, string> =>
  platform === 'win32' ? {} : { PHP_CLI_SERVER_WORKERS: '4' };

const WEB_READY_MS = 30_000;
const DEV_READY_MS = 60_000;

/** A dev script Vite runs itself, so it honours `--port` and `--strictPort` (§3.1). */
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
        const flags = port ? [...dashes, '--port', '{port}', '--strictPort'] : [];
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
      return [proc('dev', ['{pm}', 'run', facts.script ?? 'dev'], { port: true, env: { PORT: '{port}' } })];
    case 'unknown':
      return [];
  }
}

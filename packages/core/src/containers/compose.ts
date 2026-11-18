import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';

import { openNoFollow } from '#core/files/read';
import { identityFrom } from '#core/files/identity';
import { realFileSystem } from '#core/util/which';
import { containerEnv, dockerBinary, runCommand, type RunCommand } from './runtime';

// Docker Compose for `code`'s docker target and detection (run-code design §3.3, §5) and a site's services (local
// sites design §8, plan §3.4): the default file names, the global options, the check a project's compose file passes
// before Compose reads it, and what `config --format json` and `ps --format json` print, read defensively (they come
// from the user's tools and the project's files).

export const COMPOSE_FILES = ['compose.yaml', 'compose.yml', 'docker-compose.yml', 'docker-compose.yaml'];

/** Whether `folder` has a Compose file under one of its default names. */
export function hasComposeFile(folder: string): boolean {
  return COMPOSE_FILES.some((name) => realFileSystem.isFile(path.join(folder, name)));
}

/** `docker compose [-f file]` arguments. */
export const composeArgs = (composeFile: string | null): string[] =>
  composeFile === null ? ['compose'] : ['compose', '-f', composeFile];

export const MAX_COMPOSE_BYTES = 1024 * 1024;

/**
 * Compose loads the files a compose file names in `include:` and `extends:`, and since 2.26 from git and OCI
 * references too, so `config` alone could read outside the folder or reach the network. Without a YAML parser in the
 * core yet, a file that names either key anywhere is refused, as is text a YAML parser could turn into one: escapes,
 * an escaped line break (go-yaml's are LF, CR, NEL, LS and PS: review of #265), binary scalars and tag directives.
 */
const LOADS_FILES = /\b(?:include|extends)\b/i;
const HIDDEN_TEXT = /\\(?:[xuU]|[\r\n\u0085\u2028\u2029])|!!binary|tag:yaml\.org|^%TAG/m;
/** `env_file:` names files Compose reads into the environment. */
const NAMES_ENV_FILES = /\benv_file\b/;

/** A project compose file as checked: its text, the sha-256 of its bytes, and whether it names env files. */
export interface CheckedCompose {
  text: string;
  hash: string;
  envFiles: boolean;
}

export type ComposeCheck = ({ ok: true } & CheckedCompose) | { ok: false; why: string };

const NOT_REGULAR = 'is not a regular file of at most 1 MiB (a link is not followed)';

/** The bytes of `file` when it is a regular file of at most 1 MiB that isn't a link, as lstat saw it; null else. */
async function regularBytes(file: string): Promise<Buffer | null> {
  try {
    // Windows has no O_NOFOLLOW: the link is refused here, and the handle must be what lstat saw.
    const seen = await lstat(file, { bigint: true });
    if (!seen.isFile()) return null;
    const handle = await openNoFollow(file);
    try {
      const info = await handle.stat({ bigint: true });
      if (!info.isFile() || identityFrom(info) !== identityFrom(seen)) return null;
      const buffer = Buffer.alloc(MAX_COMPOSE_BYTES + 1);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      return bytesRead > MAX_COMPOSE_BYTES ? null : buffer.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

/**
 * The check a project's compose file passes before Compose reads it: a regular file, not a link, at most 1 MiB, strict
 * UTF-8 with no NUL (go-yaml decodes UTF-16 from its byte-order mark, which a UTF-8 reading would miss, and a UTF-16
 * or UTF-32 mark is never valid UTF-8), that loads no other file.
 */
export async function checkComposeFile(file: string): Promise<ComposeCheck> {
  const bytes = await regularBytes(file);
  if (bytes === null) return { ok: false, why: NOT_REGULAR };
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return { ok: false, why: 'is not UTF-8 text' };
  }
  if (text.includes('\0')) return { ok: false, why: 'is not UTF-8 text' };
  if (LOADS_FILES.test(text) || HIDDEN_TEXT.test(text))
    return { ok: false, why: 'loads other files (include: or extends:), which services don’t follow yet' };
  const hash = createHash('sha256').update(bytes).digest('hex');
  return { ok: true, text, hash, envFiles: NAMES_ENV_FILES.test(text) };
}

/** `target`'s real path; for a missing one, its nearest existing folder's real path with the rest (no links there). */
async function realOrPlanned(target: string): Promise<string> {
  const rest: string[] = [];
  let at = path.resolve(target);
  for (;;) {
    try {
      return path.join(await realpath(at), ...rest.reverse());
    } catch (error) {
      const parent = path.dirname(at);
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || parent === at) throw error;
      rest.push(path.basename(at));
      at = parent;
    }
  }
}

/** Whether `target`, its links followed, is `root` or inside it; a missing target counts by where it would be. */
export async function resolvesInside(root: string, target: string): Promise<boolean> {
  try {
    const [base, real] = await Promise.all([realpath(root), realOrPlanned(target)]);
    return real === base || real.startsWith(base + path.sep);
  } catch {
    return false;
  }
}

/** Compose reads `<project directory>/.env` to interpolate: a link there must stay inside the folder. */
export async function envFileInside(root: string): Promise<boolean> {
  const file = path.join(root, '.env');
  try {
    if (!(await lstat(file)).isSymbolicLink()) return true;
  } catch {
    return true;
  }
  return resolvesInside(root, file);
}

/**
 * The services of the folder's Compose project, its file checked as a site's is and Compose run with the child
 * environment; [] without a checked Compose file, without docker, or on any failure.
 */
export async function dockerServices(
  folder: string,
  deps: { docker?: string | null; run?: RunCommand } = {},
): Promise<string[]> {
  const name = COMPOSE_FILES.find((candidate) => realFileSystem.isFile(path.join(folder, candidate)));
  if (name === undefined) return [];
  const file = path.join(folder, name);
  if (!(await checkComposeFile(file)).ok || !(await envFileInside(folder))) return [];
  const docker = deps.docker === undefined ? dockerBinary() : deps.docker;
  if (docker === null) return [];
  const result = await (deps.run ?? runCommand)(
    docker,
    ['compose', '--project-directory', folder, '-f', file, 'config', '--services'],
    { cwd: folder, timeoutMs: 10_000, env: containerEnv(docker) },
  );
  if (result.code !== 0) return [];
  return result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

/**
 * A site's Compose command line before its subcommand: no colours, its own project name (so a file's `name:` can't
 * aim `ps` and `stop` at another project, and two folders of one name don't share containers), the site folder as the
 * project directory, then the files.
 */
export const composeBase = (project: string, root: string, files: readonly string[]): string[] => [
  'compose',
  '--ansi',
  'never',
  '-p',
  project,
  '--project-directory',
  root,
  ...files.flatMap((file) => ['-f', file]),
];

export interface ComposePort {
  target: number;
  /** As Compose has it: `'3306'`, a range `'8000-8010'`, or `''` when Compose picks the host port. */
  published: string;
  protocol: string | null;
  mode: string | null;
  /** null: every interface. */
  hostIp: string | null;
}

export interface ComposeService {
  name: string;
  image: string | null;
  /** The build context, absolute as `config` resolves it; null for an image-only service. */
  build: string | null;
  ports: ComposePort[];
  /** The services `up` starts with it. */
  dependsOn: string[];
  /** `host`: every port it opens is on the host's own interfaces. */
  networkMode: string | null;
  /** Its env files, absolute as `config --no-env-resolution` leaves them. */
  envFiles: string[];
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);
const portNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65_535 ? value : null;

/**
 * A port as `config` prints it, after Compose filled in the user's environment: only a host port (or range) and an IP
 * address are kept, so an interpolated value never reaches the panel (review of #265). An address that isn't one
 * counts as every interface.
 */
function portOf(value: unknown): ComposePort | null {
  if (!isObject(value)) return null;
  const target = portNumber(value['target']);
  if (target === null) return null;
  const published = value['published'];
  const shown = typeof published === 'string' || typeof published === 'number' ? String(published) : '';
  const hostIp = text(value['host_ip']);
  return {
    target,
    published: /^\d+(?:-\d+)?$/.test(shown) ? shown : '',
    protocol: text(value['protocol']),
    mode: text(value['mode']),
    hostIp: hostIp !== null && isIP(hostIp) !== 0 ? hostIp : null,
  };
}

/** `depends_on`: a map of names (the long form, as `config` normalizes it) or a list of them. */
const namesOf = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((name): name is string => typeof name === 'string')
    : isObject(value)
      ? Object.keys(value)
      : [];

/** `env_file`: paths, or `{ path, required }` entries since Compose 2.24. */
const envFilesOf = (value: unknown): string[] =>
  (Array.isArray(value) ? value : value === undefined ? [] : [value]).flatMap((entry: unknown) => {
    const file = isObject(entry) ? entry['path'] : entry;
    return typeof file === 'string' && file !== '' ? [file] : [];
  });

/**
 * `config --format json`: each service's name, image, build context and ports, nothing else. The output holds values
 * interpolated from `.env` (passwords), so the caller keeps only this and never logs or returns the text. Null when it
 * isn't Compose's model.
 */
export function parseConfig(stdout: string): ComposeService[] | null {
  let model: unknown;
  try {
    model = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!isObject(model) || !isObject(model['services'])) return null;
  return Object.entries(model['services']).map(([name, service]) => {
    const entry = isObject(service) ? service : {};
    const build = entry['build'];
    const ports = Array.isArray(entry['ports']) ? entry['ports'] : [];
    return {
      name,
      image: text(entry['image']),
      build: isObject(build) ? text(build['context']) : text(build),
      ports: ports.map(portOf).filter((port) => port !== null),
      dependsOn: namesOf(entry['depends_on']),
      networkMode: text(entry['network_mode']),
      envFiles: envFilesOf(entry['env_file']),
    };
  });
}

export interface ComposePublisher {
  /** The host address it binds: `0.0.0.0`, `::`, `127.0.0.1`. */
  url: string;
  target: number;
  published: number;
}

export interface ComposeContainer {
  service: string;
  /** Docker's: created, running, restarting, paused, exited, dead, removing. */
  state: string;
  /** healthy, unhealthy, starting, or '' without a health check. */
  health: string;
  exitCode: number | null;
  publishers: ComposePublisher[];
}

function containerOf(value: unknown): ComposeContainer | null {
  if (!isObject(value) || text(value['Service']) === null) return null;
  const publishers = Array.isArray(value['Publishers']) ? value['Publishers'] : [];
  return {
    service: value['Service'] as string,
    state: text(value['State']) ?? '',
    health: text(value['Health']) ?? '',
    exitCode: typeof value['ExitCode'] === 'number' ? value['ExitCode'] : null,
    publishers: publishers.flatMap((publisher) => {
      if (!isObject(publisher)) return [];
      const target = portNumber(publisher['TargetPort']);
      const published = portNumber(publisher['PublishedPort']);
      if (target === null || published === null) return [];
      return [{ url: text(publisher['URL']) ?? '0.0.0.0', target, published }];
    }),
  };
}

/** `ps --all --format json`: an array before Compose 2.21, one object per line since. Null when it isn't either. */
export function parsePs(stdout: string): ComposeContainer[] | null {
  const trimmed = stdout.trim();
  if (trimmed === '') return [];
  let rows: unknown[];
  try {
    rows = trimmed.startsWith('[')
      ? (JSON.parse(trimmed) as unknown[])
      : trimmed.split(/\r?\n/).map((line) => JSON.parse(line) as unknown);
  } catch {
    return null;
  }
  return Array.isArray(rows) ? rows.map(containerOf).filter((row) => row !== null) : null;
}

import path from 'node:path';

import { realFileSystem } from '#core/util/which';
import { dockerBinary, runCommand } from './runtime';

// Docker Compose for `code`'s docker target and detection (run-code design §3.3, §5) and a site's services (local
// sites design §8, plan §3.4): the default file names, the global options, and what `config --format json` and
// `ps --format json` print, read defensively (they come from the user's tools and the project's files).

export const COMPOSE_FILES = ['compose.yaml', 'compose.yml', 'docker-compose.yml', 'docker-compose.yaml'];

/** Whether `folder` has a Compose file under one of its default names. */
export function hasComposeFile(folder: string): boolean {
  return COMPOSE_FILES.some((name) => realFileSystem.isFile(path.join(folder, name)));
}

/** `docker compose [-f file]` arguments. */
export const composeArgs = (composeFile: string | null): string[] =>
  composeFile === null ? ['compose'] : ['compose', '-f', composeFile];

/** The services of the folder's Compose project; [] without a Compose file, without docker, or on any failure. */
export async function dockerServices(folder: string): Promise<string[]> {
  if (!hasComposeFile(folder)) return [];
  const docker = dockerBinary();
  if (docker === null) return [];
  const result = await runCommand(docker, ['compose', 'config', '--services'], {
    cwd: folder,
    timeoutMs: 10_000,
  });
  if (result.code !== 0) return [];
  return result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

/** A site's Compose command line before its subcommand: no colours, the site folder as the project, then the files. */
export const composeBase = (root: string, files: readonly string[]): string[] => [
  'compose',
  '--ansi',
  'never',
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
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);
const portNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65_535 ? value : null;

function portOf(value: unknown): ComposePort | null {
  if (!isObject(value)) return null;
  const target = portNumber(value['target']);
  if (target === null) return null;
  const published = value['published'];
  return {
    target,
    published: typeof published === 'string' || typeof published === 'number' ? String(published) : '',
    protocol: text(value['protocol']),
    mode: text(value['mode']),
    hostIp: text(value['host_ip']),
  };
}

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

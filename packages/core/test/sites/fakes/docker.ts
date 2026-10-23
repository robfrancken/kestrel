import type { CommandOptions, CommandOutput, RunCommand } from '#core/containers/runtime';

// A fake `docker` (or `podman`) CLI for the services tests: Docker is down on this machine, and unit tests never run
// it. Each command answers by its argv without Compose's global options (`--ansi never`, `-p <project>`,
// `--project-directory <root>` and every `-f <file>`): the longest key that starts that command answers it, and anything unknown succeeds silently.

export interface FakeCall {
  file: string;
  args: string[];
  options: CommandOptions;
}

export interface FakeDocker {
  run: RunCommand;
  calls: FakeCall[];
  /** The commands run so far, as their keys would match them (`compose up -d mysql`). */
  commands(): string[];
}

const GLOBAL_OPTIONS = new Set(['--ansi', '-p', '--project-directory', '-f']);

/** A command without Compose's global options and their values. */
export function commandOf(args: readonly string[]): string {
  const kept: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (GLOBAL_OPTIONS.has(args[i]!)) i++;
    else kept.push(args[i]!);
  }
  return kept.join(' ');
}

export type FakeAnswer = Partial<CommandOutput> | ((args: readonly string[]) => Partial<CommandOutput>);

export function fakeDocker(answers: Record<string, FakeAnswer> = {}): FakeDocker {
  const calls: FakeCall[] = [];
  const keys = Object.keys(answers).sort((a, b) => b.length - a.length);
  return {
    calls,
    commands: () => calls.map((call) => commandOf(call.args)),
    run(file, args, options) {
      calls.push({ file, args: [...args], options });
      const command = commandOf(args);
      const key = keys.find((candidate) => command === candidate || command.startsWith(`${candidate} `));
      const answer = key === undefined ? {} : answers[key]!;
      const output = typeof answer === 'function' ? answer(args) : answer;
      return Promise.resolve({ code: 0, stdout: '', stderr: '', ...output });
    },
  };
}

/** A running Docker with Compose `version`: what every services test starts from. */
export const readyDocker = (version = '2.29.7'): Record<string, FakeAnswer> => ({
  'compose version --short': { stdout: `${version}\n` },
  info: { stdout: '27.3.1\n' },
});

/**
 * `docker compose config --format json` for a Laravel Sail project in `root`, as Compose prints it: the app built from
 * Sail's runtime, MySQL publishing `${FORWARD_DB_PORT:-3306}:3306` on every interface, Redis on 127.0.0.1 only. The
 * environment is interpolated from `.env`, so it holds the database password.
 */
export function sailConfig(root: string): string {
  return JSON.stringify({
    name: 'shop',
    services: {
      'laravel.test': {
        build: { context: `${root}/vendor/laravel/sail/runtimes/8.4`, dockerfile: 'Dockerfile' },
        image: 'sail-8.4/app',
        ports: [
          { mode: 'ingress', target: 80, published: '80', protocol: 'tcp' },
          { mode: 'ingress', target: 5173, published: '5173', protocol: 'tcp' },
        ],
      },
      mysql: {
        image: 'mysql/mysql-server:8.0',
        environment: { MYSQL_ROOT_PASSWORD: CONFIG_SECRET, MYSQL_DATABASE: 'shop' },
        ports: [{ mode: 'ingress', target: 3306, published: '3306', protocol: 'tcp' }],
      },
      redis: {
        image: 'redis:alpine',
        ports: [{ mode: 'ingress', host_ip: '127.0.0.1', target: 6379, published: '6379', protocol: 'tcp' }],
      },
    },
  });
}

/** What `compose config --help` lists of its flags, in a Compose that has `--no-env-resolution` (2.2x). */
export const CONFIG_HELP = [
  'Usage:  docker compose config [OPTIONS] [SERVICE...]',
  '      --format string           Format the output. Values: [yaml | json] (default "yaml")',
  "      --no-env-resolution       Don't resolve service env files",
  "      --no-interpolate          Don't interpolate environment variables",
  '',
].join('\n');

/** The password `sailConfig` interpolated from `.env`: it must never leave the core's memory. */
export const CONFIG_SECRET = 's3cret-from-dot-env';

/** `docker compose ps --all --format json`, one object per line as Compose 2.21 and later print it. */
export function psLines(
  containers: {
    service: string;
    state: string;
    health?: string;
    exitCode?: number;
    publishers?: unknown[];
  }[],
): string {
  return containers
    .map((container) =>
      JSON.stringify({
        Name: `shop-${container.service}-1`,
        Service: container.service,
        State: container.state,
        Health: container.health ?? '',
        ExitCode: container.exitCode ?? 0,
        Publishers: container.publishers ?? [],
      }),
    )
    .join('\n');
}

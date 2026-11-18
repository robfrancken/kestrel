import { suiteError } from '@suite/contracts';

import { windowsSystemProgram } from '#core/util/which';

// Local sites design §3.1 and §5.6: a detected process's argv with its placeholders filled, and how the core runs it.
// Node refuses to spawn a `.cmd` or `.bat` shim without a shell, so on Windows one runs as
// `cmd.exe /d /s /c "<shim> <args>"` with every argument quoted here; an argument cmd.exe would read as syntax is
// refused, never escaped.

/** A placeholder that is absent stays as it is: `{port}` until a start gives the process its port. */
export interface Placeholders {
  php?: string | undefined;
  pm?: string | undefined;
  /** The Composer file the site's PHP runs (runtimes/composer.ts). */
  composer?: string | undefined;
  port?: number | undefined;
}

function fill(token: string, values: Placeholders): string {
  let filled = token;
  if (values.php !== undefined) filled = filled.replaceAll('{php}', values.php);
  if (values.pm !== undefined) filled = filled.replaceAll('{pm}', values.pm);
  if (values.composer !== undefined) filled = filled.replaceAll('{composer}', values.composer);
  return values.port === undefined ? filled : filled.replaceAll('{port}', String(values.port));
}

export const fillArgv = (argv: readonly string[], values: Placeholders): string[] =>
  argv.map((token) => fill(token, values));

export const fillEnv = (env: Readonly<Record<string, string>>, port: number | null): Record<string, string> =>
  Object.fromEntries(
    Object.entries(env).map(([key, value]) => [
      key,
      port === null ? value : value.replaceAll('{port}', String(port)),
    ]),
  );

export interface Command {
  command: string;
  args: string[];
  /** Windows: pass `args` as written (spawn's windowsVerbatimArguments), because they are quoted for cmd.exe here. */
  verbatim: boolean;
}

/** What cmd.exe reads as syntax in an argument, also inside quotes (`%`, `!`) or where quotes end (`"`). */
const CMD_SYNTAX = /[\^&|<>%!"\r\n]/;
/** In the shim's own path, quoted: what cmd.exe still expands or ends the quotes with. */
const CMD_EXPANDS = /[%!"\r\n]/;
/** An argument that needs no quotes. */
const CMD_PLAIN = /^[\w\-.:/\\=@+,]+$/;

const unsafe = (what: string) =>
  suiteError('INVALID_INPUT', `${what} can't be passed safely to a Windows command shim`, {
    data: { reason: 'unsafeArgument' },
  });

/** One argument for cmd.exe: as it is when plain, else in double quotes; syntax characters are refused. */
function cmdArgument(arg: string): string {
  if (CMD_SYNTAX.test(arg)) throw unsafe(`The argument ${JSON.stringify(arg)}`);
  return CMD_PLAIN.test(arg) ? arg : `"${arg}"`;
}

/**
 * The line `cmd.exe /d /s /c` runs a shim with: the shim's path in double quotes (refused when it holds what cmd.exe
 * expands even there), each argument as cmdArgument quotes it, and the whole line in one more pair of quotes, which
 * `/s` strips.
 */
function cmdLine(program: string, args: readonly string[]): string {
  if (CMD_EXPANDS.test(program)) throw unsafe(`The program path ${program}`);
  return `"${[`"${program}"`, ...args.map(cmdArgument)].join(' ')}"`;
}

/** How to spawn `program` with `args`: directly, or a Windows `.cmd`/`.bat` shim through cmd.exe (§5.6). */
export function commandFor(program: string, args: readonly string[], platform: NodeJS.Platform): Command {
  if (platform !== 'win32' || !/\.(?:cmd|bat)$/i.test(program))
    return { command: program, args: [...args], verbatim: false };
  return {
    command: windowsSystemProgram('cmd.exe'),
    args: ['/d', '/s', '/c', cmdLine(program, args)],
    verbatim: true,
  };
}

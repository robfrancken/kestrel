import path from 'node:path';

import { suiteError } from '@suite/contracts';

// The editor command (setting shell.editorCommand) as argv, never a shell line (suite principles §5.3). On Windows a
// bare program name resolves through PATH and PATHEXT, and a .cmd or .bat launcher (VS Code's code.cmd) runs through
// cmd.exe with every argument quoted and escaped for it.

export interface EditorValues {
  path: string;
  line: number;
  column: number;
}

export const editorNotSet = () =>
  suiteError('UNSUPPORTED', 'No editor command is set', { hint: 'Settings → General → Editor command' });

/** Splits a command: whitespace separates, quotes group; inside double quotes a backslash escapes `"` and `\`. */
function split(template: string): string[] {
  const words: string[] = [];
  let word: string | null = null;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < template.length; i++) {
    const char = template[i] ?? '';
    if (quote === "'") {
      if (char === "'") quote = null;
      else word += char;
    } else if (quote === '"') {
      const next = template[i + 1];
      if (char === '\\' && (next === '"' || next === '\\')) {
        word += next;
        i++;
      } else if (char === '"') quote = null;
      else word += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      word ??= '';
    } else if (/\s/.test(char)) {
      if (word !== null) words.push(word);
      word = null;
    } else {
      word = (word ?? '') + char;
    }
  }
  if (quote !== null) throw suiteError('INVALID_INPUT', 'The editor command has an unclosed quote');
  if (word !== null) words.push(word);
  return words;
}

const PLACEHOLDER = /\{(path|line|column)\}/g;

/**
 * The editor command's argv for one file. Placeholders are replaced after splitting and in one pass, so a value never
 * becomes two arguments and is never read for placeholders itself; without `{path}` the path is appended.
 */
export function editorArgv(template: string, values: EditorValues): string[] {
  const words = split(template);
  if (words.length === 0) throw editorNotSet();
  const fill = (word: string): string =>
    word.replace(PLACEHOLDER, (_match, name: keyof EditorValues) => String(values[name]));
  const argv = words.map(fill);
  return words.some((word) => word.includes('{path}')) ? argv : [...argv, values.path];
}

/**
 * Where editors put their command-line launchers. An app started from the Finder or the Dock gets launchd's PATH
 * (/usr/bin:/bin:/usr/sbin:/sbin), so `code` or `subl` from the presets would not be found on PATH alone.
 */
function editorFolders(platform: NodeJS.Platform, home: string): string[] {
  if (platform === 'darwin')
    return [
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/Applications/Visual Studio Code.app/Contents/Resources/app/bin',
      '/Applications/Cursor.app/Contents/Resources/app/bin',
      '/Applications/Sublime Text.app/Contents/SharedSupport/bin',
      path.posix.join(home, 'Library', 'Application Support', 'JetBrains', 'Toolbox', 'scripts'),
    ];
  return [
    '/usr/local/bin',
    '/usr/bin',
    '/snap/bin',
    path.posix.join(home, '.local', 'bin'),
    path.posix.join(home, '.local', 'share', 'JetBrains', 'Toolbox', 'scripts'),
  ];
}

/** macOS and Linux: a bare program name found on PATH, else in the editors' usual folders; anything else as it is. */
export function posixProgram(
  program: string,
  platform: NodeJS.Platform,
  options: { env: NodeJS.ProcessEnv; home: string; exists: (file: string) => boolean },
): string {
  if (program === '' || program.includes('/')) return program;
  const onPath = (options.env['PATH'] ?? '').split(':').filter(Boolean);
  for (const dir of [...onPath, ...editorFolders(platform, options.home)]) {
    const candidate = path.posix.join(dir, program);
    if (options.exists(candidate)) return candidate;
  }
  return program;
}

export interface Launch {
  command: string;
  args: string[];
  /** Windows: pass `args` to CreateProcess as they are (windowsVerbatimArguments). */
  verbatim: boolean;
  /** The program the editor command names, as found: a batch launcher itself, not the cmd.exe that runs it. */
  program: string;
}

// cmd.exe's metacharacters, escaped with ^ (after https://qntm.org/cmd, as cross-spawn does).
const CMD_META = /([()\][%!^"`<>&|;, *?])/g;

/** One argument for CreateProcess, then escaped for cmd.exe. */
function cmdArgument(arg: string): string {
  const quoted = `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`;
  return quoted.replace(CMD_META, '^$1');
}

/** The file a Windows program name runs, through PATH and PATHEXT; null when none exists. */
function resolveWindows(
  program: string,
  env: NodeJS.ProcessEnv,
  exists: (file: string) => boolean,
): string | null {
  const exts = (env['PATHEXT'] ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  const named = (base: string): string[] =>
    path.win32.extname(base) === '' ? exts.map((ext) => base + ext.toLowerCase()) : [base];
  const hasDir = program.includes('\\') || program.includes('/');
  const dirs = hasDir ? [''] : (env['PATH'] ?? env['Path'] ?? '').split(';').filter(Boolean);
  for (const dir of dirs)
    for (const candidate of named(dir === '' ? program : path.win32.join(dir, program)))
      if (exists(candidate)) return candidate;
  return null;
}

/** How to start argv on Windows without a shell of our own: directly, or a batch launcher through cmd.exe. */
export function windowsLaunch(
  argv: string[],
  options: { env: NodeJS.ProcessEnv; exists: (file: string) => boolean },
): Launch {
  const [program = '', ...args] = argv;
  const file = resolveWindows(program, options.env, options.exists) ?? program;
  if (!/\.(cmd|bat)$/i.test(file)) return { command: file, args, verbatim: false, program: file };
  const line = [file.replace(CMD_META, '^$1'), ...args.map(cmdArgument)].join(' ');
  return {
    command: options.env['ComSpec'] ?? options.env['COMSPEC'] ?? 'cmd.exe',
    // eslint-disable-next-line suite/no-shell-string -- each word escaped for cmd above; /s strips the outer quotes
    args: ['/d', '/s', '/c', `"${line}"`],
    verbatim: true,
    program: file,
  };
}

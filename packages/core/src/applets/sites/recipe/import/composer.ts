import type { SitesProjectSection, SitesRecipeProcess } from '@suite/contracts';

import type { ProcessTemplate } from '#core/applets/sites/detect';
import { importFile, isMapping, readJson, skippedEntry, type Imported, type SkipReason } from './source';
import { shellWords } from './words';

// Plan §3.1.3 (WP 13.8): composer.json's `dev` and `setup` scripts. Laravel's `dev` runs its processes through
// `npx concurrently "php artisan serve" … --names=…`: each command becomes a process, `php` becomes {php} and a package
// manager {pm}, and the web server and Vite take detection's argv (its loopback host and {port}). `setup`'s steps become
// the branch run's, without the steps the run does itself. Only argv-clean commands are kept: one that needs a shell
// (`needsShell`) or downloads a package to run it (`downloads`) is skipped, as is `artisan pail` (`appLog`: the site
// view shows the Laravel log already) and what only Composer can run (`composerOnly`: `@composer`, `@putenv`, another
// script, a PHP callback).

const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
const RUNNERS = new Set(['npx', 'bunx', 'pnpx']);
/** Composer's own setting for its run of `dev`, not a step. */
const DISABLE_TIMEOUT = 'Composer\\Config::disableProcessTimeout';
const CALLBACK = /^[A-Za-z_\\][A-Za-z0-9_\\]*::[A-Za-z_][A-Za-z0-9_]*$/;

/** concurrently's options that take a value (concurrently 9). */
const VALUE_OPTIONS = new Set([
  '-m',
  '--max-processes',
  '-n',
  '--names',
  '--name-separator',
  '-s',
  '--success',
  '--hide',
  '--teardown',
  '-p',
  '--prefix',
  '-c',
  '--prefix-colors',
  '-l',
  '--prefix-length',
  '-t',
  '--timestamp-format',
  '--default-input-target',
  '--kill-signal',
  '--ks',
  '--restart-tries',
  '--restart-after',
]);

/** Whether argv fetches a package to run it: `npx x`, `bunx x`, `pnpm dlx x`, `yarn dlx x`, `npm exec x`. */
const downloads = ([program, verb]: readonly string[]): boolean =>
  RUNNERS.has(program ?? '') ||
  ((program === 'pnpm' || program === 'yarn') && verb === 'dlx') ||
  (program === 'npm' && (verb === 'exec' || verb === 'x'));

/** A script's entries: Composer takes a string or a list of strings. */
const entriesOf = (script: unknown): string[] =>
  typeof script === 'string'
    ? [script]
    : Array.isArray(script)
      ? script.filter((entry): entry is string => typeof entry === 'string')
      : [];

/** A command as recipe argv with the program it was written with (`npm`, `@php`), or why it is skipped. */
type Command = { label: string } & ({ argv: string[]; program: string } | { skip: SkipReason });

/**
 * One command line as recipe argv, or why it is skipped. Its label, for a skipped entry, is the artisan command, else
 * concurrently's name for it, else the program.
 */
function commandOf(line: string, name: string | null): Command {
  const first = line.trim().split(/\s+/)[0] ?? '';
  const program = first.replace(/^@/, '');
  if (CALLBACK.test(line.trim())) return { label: line.trim(), skip: 'composerOnly' };
  if (first.startsWith('@') && first !== '@php') return { label: program, skip: 'composerOnly' };
  const words = shellWords(line);
  if (words === null) return { label: name ?? program, skip: 'needsShell' };
  if (downloads(words)) return { label: name ?? program, skip: 'downloads' };
  const [head = '', ...rest] = words;
  const argv =
    head === 'php' || head === '@php'
      ? ['{php}', ...rest]
      : PACKAGE_MANAGERS.has(head)
        ? ['{pm}', ...rest]
        : words;
  const artisan = argv[0] === '{php}' && argv[1] === 'artisan' ? argv[2] : undefined;
  return { label: artisan ?? name ?? program, argv, program: head };
}

/** The commands of a `concurrently` call with their names, or null when `words` isn't one. */
function concurrently(words: readonly string[]): { line: string; name: string | null }[] | null {
  let at = 0;
  if (RUNNERS.has(words[0] ?? '')) for (at = 1; words[at]?.startsWith('-'); at++);
  if (!/^concurrently(?:@[\w.^~-]+)?$/.test(words[at] ?? '')) return null;
  const lines: string[] = [];
  let names: string | undefined;
  let separator = ',';
  for (let index = at + 1; index < words.length; index++) {
    const word = words[index] ?? '';
    if (!word.startsWith('-') || word === '-') {
      lines.push(word);
      continue;
    }
    const equals = word.indexOf('=');
    const option = equals === -1 ? word : word.slice(0, equals);
    const value =
      equals === -1 ? (VALUE_OPTIONS.has(option) ? words[++index] : undefined) : word.slice(equals + 1);
    if (option === '-n' || option === '--names') names = value;
    else if (option === '--name-separator' && value) separator = value;
  }
  const named = names?.split(separator) ?? [];
  return lines.map((line, index) => ({ line, name: named[index]?.trim().toLowerCase() || null }));
}

const findTemplate = (detected: readonly ProcessTemplate[], key: string) =>
  detected.find((template) => template.key === key);

/** Whether argv runs the package's `dev` script: `{pm} run dev`, or `{pm} dev` for pnpm, yarn and bun. */
const runsDev = (argv: readonly string[], program: string): boolean =>
  argv.length === 3
    ? argv[1] === 'run' && argv[2] === 'dev'
    : argv.length === 2 && argv[1] === 'dev' && program !== 'npm';

/** A `dev` command as a process: web, queue and vite by what they run, anything else by concurrently's name. */
function devProcess(
  { argv, program }: { argv: string[]; program: string },
  name: string | null,
  detected: readonly ProcessTemplate[],
): { key: string; entry: SitesRecipeProcess } | { skip: SkipReason } {
  const fromDetection = (key: string) => {
    const template = findTemplate(detected, key);
    return template
      ? { key, entry: { run: [...template.argv], ...(template.takesPort ? { port: true } : {}) } }
      : null;
  };
  if (argv[0] === '{php}' && argv[1] === 'artisan') {
    // Detection's web serves with artisan only in a Laravel folder; elsewhere it is PHP's own server.
    if (argv[2] === 'serve') {
      const web = fromDetection('web');
      return web?.entry.run[1] === 'artisan' ? web : { skip: 'unknown' };
    }
    if (argv[2] === 'pail') return { skip: 'appLog' };
    if (argv[2]?.startsWith('queue:')) return { key: 'queue', entry: { run: argv } };
  }
  if (argv[0] === '{pm}' && runsDev(argv, program)) {
    const vite = fromDetection('vite');
    if (vite) return vite;
  }
  return name === null ? { skip: 'unknown' } : { key: name, entry: { run: argv } };
}

/** A setup step the branch run does itself: installs, `migrate*`, `key:generate` and `php -r` (the .env copy). */
function runStep([program, verb, command]: readonly string[]): boolean {
  if (program === 'composer') return verb === 'install' || verb === 'i';
  if (program === '{pm}') return verb === undefined || verb === 'install' || verb === 'i' || verb === 'ci';
  if (program !== '{php}') return false;
  return (
    verb === '-r' || (verb === 'artisan' && (command?.startsWith('migrate') || command === 'key:generate'))
  );
}

const runsBuild = (argv: readonly string[]): boolean =>
  argv.length === 3 && argv[0] === '{pm}' && argv[1] === 'run' && argv[2] === 'build';

export const importComposer = (
  root: string,
  detected: readonly ProcessTemplate[],
): Promise<Imported | null> =>
  importFile('composer', root, 'composer.json', readJson, (composer) => {
    const scripts = isMapping(composer['scripts']) ? composer['scripts'] : {};
    const skipped: string[] = [];
    const processes: Record<string, SitesRecipeProcess> = {};
    for (const entry of entriesOf(scripts['dev'])) {
      if (entry.trim() === DISABLE_TIMEOUT) continue;
      const words = shellWords(entry);
      const lines = (words && concurrently(words)) ?? [{ line: entry, name: null }];
      for (const { line, name } of lines) {
        const command = commandOf(line, name);
        if ('skip' in command) {
          skipped.push(skippedEntry(`scripts.dev.${command.label}`, command.skip));
          continue;
        }
        const process = devProcess(command, name, detected);
        if ('skip' in process) skipped.push(skippedEntry(`scripts.dev.${command.label}`, process.skip));
        else if (Object.hasOwn(processes, process.key))
          skipped.push(skippedEntry(`scripts.dev.${command.label}`, 'invalid'));
        else processes[process.key] = process.entry;
      }
    }
    const setup: string[][] = [];
    const build: string[][] = [];
    for (const line of entriesOf(scripts['setup'])) {
      const command = commandOf(line, null);
      if ('skip' in command) skipped.push(skippedEntry(`scripts.setup.${command.label}`, command.skip));
      else if (runStep(command.argv)) skipped.push(skippedEntry(`scripts.setup.${command.label}`, 'runStep'));
      else (runsBuild(command.argv) ? build : setup).push(command.argv);
    }
    const section: SitesProjectSection = {};
    if (Object.keys(processes).length > 0) section.processes = processes;
    if (setup.length > 0 || build.length > 0)
      section.branch = { ...(setup.length > 0 ? { setup } : {}), ...(build.length > 0 ? { build } : {}) };
    return { section, skipped };
  });

import {
  isReservedProcessKey,
  PROCESS_KEY_PATTERN,
  SitesProjectSectionSchema,
  type BranchDatabaseMode,
  type SitesProjectSection,
  type SitesRecipeProcess,
} from '@suite/contracts';

// The Recipe tab's form (local sites design §4.3, §10.1) as text fields, and the project file's `sites` section it
// writes. A command is argv: it edits as one line of tokens, quoted where a token needs it, and splits back into the
// same list; nothing here is a shell. Saving starts from the section as it was read, so keys this version doesn't know
// stay, at every level. Validation is the contract's own schema; each refused field gets its locale message.

export interface ProcessForm {
  key: string;
  /** The command as one line of tokens (argvText). */
  run: string;
  port: boolean;
  /** Off until the user starts it (`start: 'manual'`). */
  manual: boolean;
  /** Set to null in the file: a detected process that doesn't run. */
  removed: boolean;
}

export interface RecipeForm {
  php: string;
  node: string;
  docroot: string;
  processes: ProcessForm[];
  compose: string;
  /** Service names, separated by spaces or commas. */
  start: string;
  /** '': the Run branch dialog's own pick. */
  database: BranchDatabaseMode | '';
  /** One command per line. */
  setup: string;
  build: string;
  env: { key: string; value: string }[];
}

type Section = SitesProjectSection;
type Branch = NonNullable<Section['branch']>;
type Services = NonNullable<Section['services']>;

const PLAIN_TOKEN = /^[^\s'"\\]+$/;

/** Tokens as one line: plain tokens bare, any other single-quoted (POSIX), so parseArgv gives the same list back. */
export const argvText = (argv: readonly string[]): string =>
  argv.map((token) => (PLAIN_TOKEN.test(token) ? token : `'${token.replaceAll("'", `'\\''`)}'`)).join(' ');

/**
 * A typed line as tokens. Words split on unquoted whitespace; '…' is literal; "…" lets a backslash escape `"` and `\`;
 * outside quotes a backslash escapes the next character. Nothing is expanded. Null for an unterminated quote.
 */
export function parseArgv(line: string): string[] | null {
  const tokens: string[] = [];
  let token: string | null = null;
  for (let at = 0; at < line.length; at++) {
    const char = line[at] as string;
    if (/\s/.test(char)) {
      if (token !== null) tokens.push(token);
      token = null;
    } else if (char === "'" || char === '"') {
      const close = char;
      token ??= '';
      for (at++; line[at] !== close; at++) {
        if (at >= line.length) return null;
        if (close === '"' && line[at] === '\\' && (line[at + 1] === '"' || line[at + 1] === '\\')) at++;
        token += line[at];
      }
    } else {
      if (char === '\\' && at + 1 < line.length) at++;
      token = (token ?? '') + line[at];
    }
  }
  if (token !== null) tokens.push(token);
  return tokens;
}

/** Non-blank lines, trimmed. */
const linesOf = (text: string): string[] =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');

/** The tokens of a typed command; an unterminated quote gives none, which the schema refuses. */
const tokensOf = (line: string): string[] => parseArgv(line) ?? [];

/** A personal process's command from the lines main's box shows (`<key>: <command line>`, sites.recipe.get). */
export function personalRun(commands: readonly string[], key: string): string[] | null {
  const line = commands.find((command) => command.startsWith(`${key}: `));
  return line === undefined ? null : parseArgv(line.slice(key.length + 2));
}

/** Why a new process can't take this name: the key rule, the Laravel log's and the fix tasks' keys, or a taken one. */
export function processKeyProblem(
  key: string,
  taken: readonly string[],
): 'pattern' | 'reserved' | 'taken' | null {
  if (!PROCESS_KEY_PATTERN.test(key)) return 'pattern';
  if (isReservedProcessKey(key)) return 'reserved';
  return taken.includes(key) ? 'taken' : null;
}

export function toForm(section: Section | null): RecipeForm {
  const branch = section?.branch;
  return {
    php: section?.php ?? '',
    node: section?.node ?? '',
    docroot: section?.docroot ?? '',
    processes: Object.entries(section?.processes ?? {}).map(([key, entry]) => ({
      key,
      run: entry === null ? '' : argvText(entry.run),
      port: entry?.port === true,
      manual: entry?.start === 'manual',
      removed: entry === null,
    })),
    compose: section?.services?.compose ?? '',
    start: (section?.services?.start ?? []).join(' '),
    database: branch?.database ?? '',
    setup: (branch?.setup ?? []).map(argvText).join('\n'),
    build: (branch?.build ?? []).map(argvText).join('\n'),
    env: Object.entries(branch?.env ?? {}).map(([key, value]) => ({ key, value })),
  };
}

/** Sets an optional key, or removes it when the value is undefined (absent keys default in the core). */
function optional<T extends object, K extends keyof T>(target: T, key: K, value: T[K] | undefined): void {
  if (value === undefined) delete target[key];
  else target[key] = value;
}

/** A list the form edits: written when it has entries or the file had it, else left out. */
const listOr = <T>(list: T[], known: unknown): T[] | undefined =>
  list.length > 0 || known !== undefined ? list : undefined;

/** A nested object: left out when the form emptied it and the file didn't have it. */
const objectOr = <T extends object>(value: T, known: unknown): T | undefined =>
  Object.keys(value).length > 0 || known !== undefined ? value : undefined;

function processOf(
  row: ProcessForm,
  known: SitesRecipeProcess | null | undefined,
): SitesRecipeProcess | null {
  if (row.removed) return null;
  const entry: SitesRecipeProcess = { ...known, run: tokensOf(row.run) };
  // A switch the user didn't change keeps the file's exact value (an explicit `port: false` stays).
  if (row.port !== (known?.port === true)) optional(entry, 'port', row.port || undefined);
  if (row.manual !== (known?.start === 'manual')) optional(entry, 'start', row.manual ? 'manual' : undefined);
  return entry;
}

export function fromForm(form: RecipeForm, base: Section | null): Section {
  const section: Section = { ...base };
  optional(section, 'php', form.php.trim() || undefined);
  optional(section, 'node', form.node.trim() || undefined);
  optional(section, 'docroot', form.docroot.trim() || undefined);

  const processes: NonNullable<Section['processes']> = {};
  for (const row of form.processes) processes[row.key] = processOf(row, base?.processes?.[row.key]);
  optional(section, 'processes', objectOr(processes, base?.processes));

  const services: Services = { ...base?.services };
  optional(services, 'compose', form.compose.trim() || undefined);
  const names = form.start.split(/[\s,]+/).filter((name) => name !== '');
  optional(services, 'start', listOr(names, base?.services?.start));
  optional(section, 'services', objectOr(services, base?.services));

  const known = base?.branch;
  const branch: Branch = { ...known };
  optional(branch, 'database', form.database || undefined);
  optional(branch, 'setup', listOr(linesOf(form.setup).map(tokensOf), known?.setup));
  optional(branch, 'build', listOr(linesOf(form.build).map(tokensOf), known?.build));
  const env = Object.fromEntries(form.env.map(({ key, value }) => [key, value]));
  optional(branch, 'env', objectOr(env, known?.env));
  optional(section, 'branch', objectOr(branch, known));
  return section;
}

/** The form field a schema issue's path points at, and its message's name; null: the section as a whole. */
function fieldOf(path: readonly PropertyKey[]): [field: string, message: string] | null {
  const [root, key, sub] = path.map(String);
  if (root === 'php' || root === 'node') return [root, 'constraint'];
  if (root === 'docroot') return [root, 'path'];
  if (root === 'processes' && key !== undefined && (sub === undefined || sub === 'run'))
    return [`processes.${key}.run`, 'run'];
  if (root === 'services' && key === 'compose') return ['services.compose', 'compose'];
  if (root === 'services' && key === 'start') return ['services.start', 'services'];
  if (root === 'branch' && (key === 'setup' || key === 'build')) return [`branch.${key}`, 'commands'];
  if (root === 'branch' && key === 'database') return ['branch.database', 'database'];
  if (root === 'branch' && key === 'env' && sub !== undefined) return [`branch.env.${sub}`, 'envKey'];
  return null;
}

/** The command fields whose text has an unterminated quote, by field. */
function quoteErrors(form: RecipeForm): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const row of form.processes)
    if (!row.removed && parseArgv(row.run) === null)
      errors[`processes.${row.key}.run`] = 'sites.recipe.invalid.quote';
  for (const list of ['setup', 'build'] as const)
    if (linesOf(form[list]).some((line) => parseArgv(line) === null))
      errors[`branch.${list}`] = 'sites.recipe.invalid.quote';
  return errors;
}

/**
 * The fields the contract refuses, each with the i18n key of its message (`sites.recipe.invalid.<name>`), under the
 * field's path: `processes.<key>.run`, `branch.env.<key>`, … What no field shows (the section's size, a forbidden key
 * the file already had) is under `section`. Empty when the form saves as it is.
 */
export function formErrors(form: RecipeForm, base: Section | null): Record<string, string> {
  const errors = quoteErrors(form);
  const parsed = SitesProjectSectionSchema.safeParse(fromForm(form, base));
  if (parsed.success) return errors;
  for (const issue of parsed.error.issues) {
    const [field, message] = fieldOf(issue.path) ?? ['section', 'section'];
    errors[field] ??= `sites.recipe.invalid.${message}`;
  }
  return errors;
}

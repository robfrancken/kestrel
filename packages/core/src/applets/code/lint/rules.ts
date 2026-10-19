import { CODE_LINT_SEVERITY, type CodeLintFinding, type CodeLintRule } from '@suite/contracts';

import type { PhpToken } from './lexer';

// Query-lens design §5.6: the lint's rules, matched over the significant tokens. PHP's function, method and class
// names are case-insensitive; a class is compared by its last namespace segment (`\Illuminate\…\DB` is `DB`). Each
// call gets at most one finding: the first rule in the table's order that matches it.

/** `->name(` calls, whatever the object. */
const METHOD_RULES = new Map<string, CodeLintRule>([
  ['truncate', 'truncate'],
  ['forcedelete', 'forceDelete'],
  ['statement', 'rawStatement'],
  ['unprepared', 'rawStatement'],
  ['getpdo', 'rawStatement'],
  ['commit', 'transactionControl'],
  ['rollback', 'transactionControl'],
  ['notify', 'sideEffect'],
  ['dispatch', 'sideEffect'],
]);

/** Calls of global functions. */
const FUNCTION_RULES = new Map<string, CodeLintRule>([
  ['exec', 'shell'],
  ['shell_exec', 'shell'],
  ['system', 'shell'],
  ['passthru', 'shell'],
  ['proc_open', 'shell'],
  ['popen', 'shell'],
  ['dispatch', 'sideEffect'],
  ['event', 'sideEffect'],
  ['unlink', 'sideEffect'],
  ['file_put_contents', 'sideEffect'],
]);

const DB_RAW_METHODS = new Set(['statement', 'unprepared', 'getpdo']);
const DB_TRANSACTION_METHODS = new Set(['commit', 'rollback']);
const ARTISAN_METHODS = new Set(['call', 'queue']);
const MIGRATE_COMMANDS = ['migrate', 'db:wipe', 'db:seed'];

/** Facades whose every call is a side effect (`Mail::fake()` too: a needless warning is cheap). */
const SIDE_EFFECT_CLASSES = new Set(['mail', 'notification', 'bus', 'queue', 'http', 'redis']);

/** The `Storage::` and `File::` methods that write. */
const FILE_WRITES = new Set(
  [
    'put',
    'putFile',
    'putFileAs',
    'prepend',
    'append',
    'delete',
    'deleteDirectory',
    'deleteDirectories',
    'makeDirectory',
    'move',
    'copy',
    'writeStream',
    'setVisibility',
    'replace',
    'replaceInFile',
    'link',
    'moveDirectory',
    'copyDirectory',
    'cleanDirectory',
    'chmod',
    'ensureDirectoryExists',
  ].map((name) => name.toLowerCase()),
);

/** The `Cache::` methods that write. */
const CACHE_WRITES = new Set(
  [
    'put',
    'set',
    'add',
    'increment',
    'decrement',
    'forever',
    'forget',
    'flush',
    'remember',
    'rememberForever',
    'sear',
    'pull',
    'putMany',
    'setMultiple',
    'delete',
    'deleteMultiple',
    'clear',
    'touch',
    'flexible',
  ].map((name) => name.toLowerCase()),
);

/** Static calls that pick a connection, disk or store: the call chained to them is the one judged. */
const PICKERS = new Map([
  ['schema', new Set(['connection'])],
  ['storage', new Set(['disk', 'drive'])],
  ['cache', new Set(['store', 'driver'])],
  ['redis', new Set(['connection'])],
]);

/** Keywords that make the name after them a declaration or a class, not a function call. */
const NOT_CALLED_AFTER = new Set(['function', 'fn', 'new', 'const']);

const isOperator = (token: PhpToken | undefined, text: string): boolean =>
  token?.kind === 'operator' && token.text === text;
const isArrow = (token: PhpToken | undefined): boolean => isOperator(token, '->') || isOperator(token, '?->');
const className = (name: string): string => name.slice(name.lastIndexOf('\\') + 1).toLowerCase();

/** Leaves out whitespace, comments and attributes (whose arguments are constant expressions, never calls). */
function significant(tokens: readonly PhpToken[]): PhpToken[] {
  const kept: PhpToken[] = [];
  let attributeDepth = 0;
  for (const token of tokens) {
    if (token.kind === 'whitespace' || token.kind === 'comment') continue;
    if (attributeDepth > 0) {
      if (token.kind === 'attribute' || isOperator(token, '[')) attributeDepth++;
      else if (isOperator(token, ']')) attributeDepth--;
    } else if (token.kind === 'attribute') attributeDepth = 1;
    else kept.push(token);
  }
  return kept;
}

/** For each `(`, the index of its `)`; -1 when it has none (other entries are unused). */
function closingParens(tokens: readonly PhpToken[]): Int32Array {
  const closing = new Int32Array(tokens.length).fill(-1);
  const open: number[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (isOperator(token, '(')) open.push(i);
    else if (isOperator(token, ')')) {
      const at = open.pop();
      if (at !== undefined) closing[at] = i;
    }
  }
  return closing;
}

/** `Artisan::call('migrate…')` and the like: the first argument starts with a quoted migrate, db:wipe or db:seed. */
function isMigrateCommand(argument: PhpToken | undefined): boolean {
  if (argument?.kind !== 'string' || !(argument.text.startsWith("'") || argument.text.startsWith('"')))
    return false;
  const command = argument.text.slice(1).trimStart().toLowerCase();
  return MIGRATE_COMMANDS.some((prefix) => command.startsWith(prefix));
}

/** The rule for a static call `cls::method(`, both lowercased; `argument` is its first argument's first token. */
function staticRule(cls: string, method: string, argument: PhpToken | undefined): CodeLintRule | null {
  if (method === 'truncate') return 'truncate';
  if (method === 'forcedelete') return 'forceDelete';
  if (cls === 'db' && DB_RAW_METHODS.has(method)) return 'rawStatement';
  const artisan = cls === 'artisan' && ARTISAN_METHODS.has(method);
  if (artisan && isMigrateCommand(argument)) return 'migrate';
  if (cls === 'schema' && method !== 'connection' && !method.startsWith('has') && !method.startsWith('get'))
    return 'schema';
  if (cls === 'process') return 'shell';
  if (cls === 'db' && DB_TRANSACTION_METHODS.has(method)) return 'transactionControl';
  if (artisan) return 'artisan';
  if (
    method === 'dispatch' ||
    SIDE_EFFECT_CLASSES.has(cls) ||
    ((cls === 'storage' || cls === 'file') && FILE_WRITES.has(method)) ||
    (cls === 'cache' && CACHE_WRITES.has(method))
  )
    return 'sideEffect';
  return null;
}

/** The rule for a global function call; a namespaced name (`App\exec`) is another function. */
function functionRule(name: string): CodeLintRule | null {
  const bare = name.startsWith('\\') ? name.slice(1) : name;
  return bare.includes('\\') ? null : (FUNCTION_RULES.get(bare.toLowerCase()) ?? null);
}

/** Whether a name followed by `(` after `previous` calls a global function (not a method, class or declaration). */
function isFunctionCall(previous: PhpToken | undefined): boolean {
  if (previous === undefined) return true;
  if (previous.kind === 'name') return !NOT_CALLED_AFTER.has(previous.text.toLowerCase());
  return !isArrow(previous) && !isOperator(previous, '::');
}

/** The lint's findings over a token list from lexPhp, sorted by position. */
export function matchRules(all: readonly PhpToken[]): CodeLintFinding[] {
  const tokens = significant(all);
  let closing: Int32Array | undefined; // built when a chained call first needs it
  const findings: CodeLintFinding[] = [];
  /** The `->` of a call a chained judgement already reported. */
  let coveredArrow = -1;

  const add = (rule: CodeLintRule, from: PhpToken, to: PhpToken): void => {
    findings.push({
      rule,
      severity: CODE_LINT_SEVERITY[rule],
      line: from.line,
      column: from.column,
      endLine: to.endLine,
      endColumn: to.endColumn,
    });
  };

  /** The index of the `->` of a `->name(` call chained right after the call whose `(` is at `open`, or -1. */
  const chainedArrow = (open: number): number => {
    closing ??= closingParens(tokens);
    const close = closing[open] ?? -1;
    if (close === -1 || !isArrow(tokens[close + 1])) return -1;
    return tokens[close + 2]?.kind === 'name' && isOperator(tokens[close + 3], '(') ? close + 1 : -1;
  };

  /** A static call `Class::method(` whose class token is at `i`. */
  const staticCall = (i: number): void => {
    const classToken = tokens[i] as PhpToken;
    let methodToken = tokens[i + 2] as PhpToken;
    const cls = classToken.kind === 'name' ? className(classToken.text) : '';
    let method = methodToken.text.toLowerCase();
    let arrow = -1;
    if (PICKERS.get(cls)?.has(method)) {
      arrow = chainedArrow(i + 3);
      if (arrow !== -1) {
        methodToken = tokens[arrow + 1] as PhpToken;
        method = methodToken.text.toLowerCase();
      }
    }
    // A named first argument (`command: 'migrate'`) is still the first.
    const argument =
      tokens[i + 4]?.kind === 'name' && isOperator(tokens[i + 5], ':') ? tokens[i + 6] : tokens[i + 4];
    const rule = staticRule(cls, method, argument);
    if (rule === null) return;
    add(rule, classToken, methodToken);
    if (arrow !== -1) coveredArrow = arrow;
  };

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i] as PhpToken;
    const next = tokens[i + 1];
    if (token.kind === 'backtick') add('shell', token, token);
    else if (
      (token.kind === 'name' || token.kind === 'variable') &&
      isOperator(next, '::') &&
      tokens[i + 2]?.kind === 'name' &&
      isOperator(tokens[i + 3], '(')
    )
      staticCall(i);
    else if (token.kind === 'name' && isOperator(next, '(') && isFunctionCall(tokens[i - 1])) {
      const rule = functionRule(token.text);
      if (rule !== null) add(rule, token, token);
    } else if (
      token.kind === 'name' &&
      next?.kind === 'name' &&
      token.text.toLowerCase() === 'new' &&
      className(next.text) === 'pdo'
    )
      add('rawStatement', token, next);
    else if (
      isArrow(token) &&
      i !== coveredArrow &&
      next?.kind === 'name' &&
      isOperator(tokens[i + 2], '(')
    ) {
      const rule = METHOD_RULES.get(next.text.toLowerCase());
      if (rule !== undefined) add(rule, next, next);
    }
  }
  return findings.sort((a, b) => a.line - b.line || a.column - b.column);
}

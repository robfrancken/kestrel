import { CODE_LINT_SEVERITY, type CodeLintFinding, type CodeLintRule } from '@suite/contracts';

// The pre-run lint in the mock (query-lens design §5.6; C7 plan, Task 3): simpler than the core's lexer, with the
// same findings and spans (C6a plan, Task 6). A scanner blanks comments, strings, heredoc, nowdoc and inline HTML
// with spaces, keeping line breaks so positions hold; regular expressions then find the calls each rule names.
// PHP's function, method and class names are case-insensitive, and so are the patterns.

interface Blanked {
  /** The code with everything that isn't PHP code replaced by spaces. */
  text: string;
  /** Quoted strings by start offset: their content, for Artisan's first argument. */
  strings: Map<number, string>;
  /** Backtick strings, [start, end), for the shell rule. */
  backticks: Array<[number, number]>;
}

const HEREDOC = /<<<[ \t]*(["']?)([A-Za-z_\x80-￿][\w\x80-￿]*)\1\r?\n/y;

/** The end of a quoted string starting at `start` (after its closing quote; the end of the code if unterminated). */
function quotedEnd(code: string, start: number): number {
  const quote = code[start];
  let i = start + 1;
  while (i < code.length && code[i] !== quote) i += code[i] === '\\' ? 2 : 1;
  return Math.min(i + 1, code.length);
}

function blank(code: string): Blanked {
  // UTF-16 code units, so offsets in `text` are the code's.
  const out = code.split('');
  const strings = new Map<number, string>();
  const backticks: Array<[number, number]> = [];
  const wipe = (from: number, to: number): void => {
    for (let k = from; k < to; k++) if (out[k] !== '\n' && out[k] !== '\r') out[k] = ' ';
  };
  let i = 0;
  let html = false;
  while (i < code.length) {
    if (html) {
      const open = code.slice(i).search(/<\?(?:php\b|=)/i);
      const end = open < 0 ? code.length : i + open;
      wipe(i, end);
      html = false;
      i = end;
      continue;
    }
    const c = code[i];
    const next = code[i + 1];
    if (c === '?' && next === '>') {
      html = true;
      i += 2;
    } else if (c === '#' && next === '[') {
      i += 2; // an attribute: its contents are code
    } else if (c === '#' || (c === '/' && next === '/')) {
      const rest = code.slice(i);
      const stop = rest.search(/\n|\?>/);
      const end = stop < 0 ? code.length : i + stop;
      wipe(i, end);
      i = end;
    } else if (c === '/' && next === '*') {
      const close = code.indexOf('*/', i + 2);
      const end = close < 0 ? code.length : close + 2;
      wipe(i, end);
      i = end;
    } else if (c === "'" || c === '"' || c === '`') {
      const end = quotedEnd(code, i);
      if (c === '`') backticks.push([i, end]);
      else strings.set(i, code.slice(i + 1, end - 1));
      wipe(i, end);
      i = end;
    } else if (c === '<' && code.startsWith('<<<', i)) {
      HEREDOC.lastIndex = i;
      const opening = HEREDOC.exec(code);
      if (!opening) {
        i += 3;
        continue;
      }
      const closing = new RegExp(`\\n[ \\t]*${opening[2]}(?![\\w\\x80-\\uffff])`, 'g');
      closing.lastIndex = HEREDOC.lastIndex - 1;
      const found = closing.exec(code);
      const end = found ? found.index + found[0].length : code.length;
      wipe(i, end);
      i = end;
    } else {
      i++;
    }
  }
  return { text: out.join(''), strings, backticks };
}

type Span = [number, number];

const STATIC_CALL = /(?<![\w$\\])(\$?\\?[A-Za-z_][\w\\]*)\s*::\s*([A-Za-z_]\w*)/g;
const METHOD_CALL = /(?:\?->|->)\s*([A-Za-z_]\w*)\s*\(/g;
const FUNCTION_CALL = /(?<![\w$>:\\])\\?([A-Za-z_]\w*)\s*\(/g;
const NEW_PDO = /\bnew\s+\\?PDO\b/gi;

const SHELL_FUNCTIONS = new Set(['exec', 'shell_exec', 'system', 'passthru', 'proc_open', 'popen']);
const SIDE_EFFECT_FUNCTIONS = new Set(['dispatch', 'event', 'unlink', 'file_put_contents']);
const SIDE_EFFECT_CLASSES = new Set(['mail', 'notification', 'bus', 'queue', 'http', 'redis']);
const STORAGE_WRITES = new Set(
  [
    'put',
    'putFile',
    'putFileAs',
    'prepend',
    'append',
    'delete',
    'copy',
    'move',
    'makeDirectory',
    'deleteDirectory',
    'writeStream',
    'setVisibility',
  ].map((m) => m.toLowerCase()),
);
const FILE_WRITES = new Set(
  [
    'put',
    'replace',
    'replaceInFile',
    'prepend',
    'append',
    'delete',
    'move',
    'copy',
    'link',
    'relativeLink',
    'chmod',
    'makeDirectory',
    'ensureDirectoryExists',
    'moveDirectory',
    'copyDirectory',
    'deleteDirectory',
    'deleteDirectories',
    'cleanDirectory',
  ].map((m) => m.toLowerCase()),
);
const CACHE_WRITES = new Set(
  [
    'put',
    'set',
    'add',
    'forever',
    'increment',
    'decrement',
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
  ].map((m) => m.toLowerCase()),
);
/** The static calls that pick a disk, store or connection: the rule judges the method called on what they return. */
const SELECTORS: Record<string, Set<string>> = {
  storage: new Set(['disk', 'drive']),
  cache: new Set(['store', 'driver']),
  schema: new Set(['connection']),
};
const MIGRATING = /^(?:migrate|db:wipe|db:seed)/;

const isSchemaRead = (method: string): boolean => /^(?:has|get)/i.test(method);

/** The method called on the result of the call at `open` (`(…)->m`), and where its name ends. */
function chained(text: string, open: number): { method: string; end: number } | null {
  let i = open;
  while (/\s/.test(text[i] ?? '')) i++;
  if (text[i] !== '(') return null;
  let depth = 0;
  for (; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) break;
  }
  const after = /^\s*\??->\s*([A-Za-z_]\w*)/.exec(text.slice(i + 1));
  return after ? { method: after[1]!, end: i + 1 + after[0].length } : null;
}

/** The first argument of the call whose `(` follows `from`, when it is a quoted string. */
function firstStringArgument(blanked: Blanked, from: number): string | null {
  let i = from;
  while (/\s/.test(blanked.text[i] ?? '')) i++;
  if (blanked.text[i] !== '(') return null;
  for (i++; i < blanked.text.length; i++) {
    const found = blanked.strings.get(i);
    if (found !== undefined) return found;
    if (!/\s/.test(blanked.text[i]!)) return null;
  }
  return null;
}

/** The rule a static call `Class::method` breaks, and its span. */
function staticRule(blanked: Blanked, match: RegExpExecArray): [CodeLintRule, Span] | null {
  const start = match.index;
  const end = start + match[0].length;
  const cls = (match[1]!.split('\\').pop() ?? '').toLowerCase();
  const method = match[2]!.toLowerCase();
  const span: Span = [start, end];
  if (method === 'truncate' && /^\s*\(/.test(blanked.text.slice(end))) return ['truncate', span];
  if (method === 'forcedelete' && /^\s*\(/.test(blanked.text.slice(end))) return ['forceDelete', span];
  const selectors = SELECTORS[cls];
  if (selectors?.has(method)) {
    const call = chained(blanked.text, end);
    if (!call) return null;
    const judged = call.method.toLowerCase();
    const chainSpan: Span = [start, call.end];
    if (cls === 'schema') return isSchemaRead(judged) ? null : ['schema', chainSpan];
    const writes = cls === 'storage' ? STORAGE_WRITES : CACHE_WRITES;
    return writes.has(judged) ? ['sideEffect', chainSpan] : null;
  }
  switch (cls) {
    case 'db':
      if (method === 'statement' || method === 'unprepared') return ['rawStatement', span];
      if (method === 'commit' || method === 'rollback') return ['transactionControl', span];
      return null;
    case 'artisan': {
      if (method !== 'call' && method !== 'queue') return null;
      const command = firstStringArgument(blanked, end);
      return [command !== null && MIGRATING.test(command) ? 'migrate' : 'artisan', span];
    }
    case 'schema':
      return isSchemaRead(method) ? null : ['schema', span];
    case 'process':
      return ['shell', span];
    case 'event':
      return method === 'dispatch' ? ['sideEffect', span] : null;
    case 'storage':
      return STORAGE_WRITES.has(method) ? ['sideEffect', span] : null;
    case 'file':
      return FILE_WRITES.has(method) ? ['sideEffect', span] : null;
    case 'cache':
      return CACHE_WRITES.has(method) ? ['sideEffect', span] : null;
    default:
      return SIDE_EFFECT_CLASSES.has(cls) ? ['sideEffect', span] : null;
  }
}

function methodRule(method: string): CodeLintRule | null {
  switch (method.toLowerCase()) {
    case 'truncate':
      return 'truncate';
    case 'forcedelete':
      return 'forceDelete';
    case 'statement':
    case 'unprepared':
    case 'getpdo':
      return 'rawStatement';
    case 'commit':
    case 'rollback':
      return 'transactionControl';
    case 'notify':
      return 'sideEffect';
    default:
      return null;
  }
}

/** The rule a global function call breaks; never a method, a static call, a declaration or `new`. */
function functionRule(text: string, match: RegExpExecArray): CodeLintRule | null {
  const name = match[1]!.toLowerCase();
  const rule = SHELL_FUNCTIONS.has(name) ? 'shell' : SIDE_EFFECT_FUNCTIONS.has(name) ? 'sideEffect' : null;
  if (rule === null) return null;
  const before = text.slice(0, match.index).trimEnd();
  if (before.endsWith('->') || before.endsWith('::') || /\b(?:function|fn|new)$/i.test(before)) return null;
  return rule;
}

/** 1-based line and column of each offset, the end exclusive; a CRLF's \r ends its line. */
function positions(code: string): (offset: number) => { line: number; column: number } {
  const starts = [0];
  for (let i = 0; i < code.length; i++) if (code[i] === '\n') starts.push(i + 1);
  return (offset) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (starts[mid]! <= offset) low = mid;
      else high = mid - 1;
    }
    return { line: low + 1, column: offset - starts[low]! + 1 };
  };
}

/** The findings of `code`, sorted by position; one per occurrence. */
export function lint(code: string): CodeLintFinding[] {
  const blanked = blank(code);
  const { text } = blanked;
  const found: Array<[CodeLintRule, Span]> = [];
  for (const match of text.matchAll(STATIC_CALL)) {
    const rule = staticRule(blanked, match);
    if (rule) found.push(rule);
  }
  for (const match of text.matchAll(METHOD_CALL)) {
    const rule = methodRule(match[1]!);
    const start = match.index + match[0].indexOf(match[1]!, match[0].indexOf('>') + 1);
    if (rule) found.push([rule, [start, start + match[1]!.length]]);
  }
  for (const match of text.matchAll(FUNCTION_CALL)) {
    const rule = functionRule(text, match);
    const start = match.index + match[0].indexOf(match[1]!);
    if (rule) found.push([rule, [start, start + match[1]!.length]]);
  }
  for (const match of text.matchAll(NEW_PDO))
    found.push(['rawStatement', [match.index, match.index + match[0].length]]);
  for (const span of blanked.backticks) found.push(['shell', span]);

  const at = positions(code);
  return found
    .sort(([, a], [, b]) => a[0] - b[0] || a[1] - b[1])
    .map(([rule, [start, end]]) => {
      const from = at(start);
      const to = at(end);
      return {
        rule,
        severity: CODE_LINT_SEVERITY[rule],
        line: from.line,
        column: from.column,
        endLine: to.line,
        endColumn: to.column,
      };
    });
}

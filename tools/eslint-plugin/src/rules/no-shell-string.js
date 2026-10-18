import { literalString } from '../ast.js';

// Shell commands are never assembled inline from values (reviewing-for-security): a value spliced into shell text can
// end the command and start another. Reported when it is a template literal with a substitution or a `+`
// concatenation: the command of child_process's exec and execSync, of an SSH session's exec and spawn (an
// SshSession, or ssh2's Client; needs type information), and a script in an argv array: after `-c` that follows a
// POSIX shell (`docker exec … sh -c <script>`, `spawn('sh', ['-c', script])`), or after cmd.exe's `/c`. A
// substitution that quotes its value (shellQuote(…)) or is a number literal is fine. Pass values as argv (execFile,
// spawn) instead, or build the command in a named builder that documents how each value is quoted.

/** child_process, with or without `node:`. */
const CHILD_PROCESS = /^(?:node:)?child_process$/;

/** child_process functions that run their command through a shell. */
const SHELL_FUNCTIONS = new Set(['exec', 'execSync']);

/** Remote-command methods of the SSH types below. */
const SSH_METHODS = new Set(['exec', 'spawn']);

/** SSH types whose exec and spawn run a remote shell, each with the files that may declare it (null: any). */
const SSH_TYPES = /** @type {Readonly<Record<string, RegExp | null>>} */ ({
  SshSession: null,
  Client: /[\\/]ssh2[\\/]/,
});

/** A POSIX shell, by name or absolute path: its `-c` runs the next argument as a script. */
const POSIX_SHELL = /^(?:(?:\/usr)?\/bin\/)?(?:sh|bash|zsh|dash|ash|ksh)$/;

/** cmd.exe's flag that runs the rest of the line; no other argv uses it. */
const CMD_SCRIPT_FLAG = /^\/c$/i;

/** Functions whose result is a safely quoted shell word. */
const QUOTING = new Set(['shellQuote']);

/**
 * A substitution that can't change the command's shape: a quoting call or a number literal.
 * @param {import('estree').Node} node
 */
function isSafeValue(node) {
  if (node.type === 'Literal') return typeof node.value === 'number';
  return node.type === 'CallExpression' && node.callee.type === 'Identifier' && QUOTING.has(node.callee.name);
}

/**
 * True when `node` splices a value into text: a template literal or `+` concatenation with an unsafe part.
 * @param {import('estree').Node} node
 * @returns {boolean}
 */
function splicesValue(node) {
  if (node.type === 'TemplateLiteral') return node.expressions.some((expression) => !isSafeValue(expression));
  if (node.type !== 'BinaryExpression' || node.operator !== '+') return false;
  return [node.left, node.right].some(
    (part) =>
      part.type !== 'PrivateIdentifier' &&
      literalString(part) === null &&
      (part.type === 'TemplateLiteral' || part.type === 'BinaryExpression'
        ? splicesValue(part)
        : !isSafeValue(part)),
  );
}

/** @param {import('estree').Node | null | undefined} node */
const isPosixShell = (node) => POSIX_SHELL.test(literalString(node) ?? '');

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: { description: 'Ban shell commands built from values with template literals or concatenation' },
    schema: [],
    messages: {
      spliced:
        'Do not build {{what}} with a template literal or concatenation: pass values as argv, or quote each one ' +
        'with shellQuote() in a builder that documents it.',
    },
  },
  create(context) {
    /** Local names bound to child_process's shell functions, and to the module itself. */
    const shellFunctions = new Set();
    const childProcessModules = new Set();
    const services = /** @type {any} */ (context.sourceCode.parserServices);
    const typed = services?.program ? services : null;

    /**
     * @param {import('estree').Node | import('estree').SpreadElement | null | undefined} node
     * @param {string} what
     */
    const check = (node, what) => {
      if (node && node.type !== 'SpreadElement' && splicesValue(node))
        context.report({ node, messageId: 'spliced', data: { what } });
    };

    /** @param {import('estree').Node} node */
    const isSshReceiver = (node) => {
      if (!typed) return false;
      const type = typed.getTypeAtLocation(node);
      /** @type {any[]} */
      const types = type.isUnion() ? type.types : [type];
      return types.some((member) => {
        const symbol = member.getSymbol() ?? member.aliasSymbol;
        const name = symbol?.getName();
        if (name === undefined || !Object.hasOwn(SSH_TYPES, name)) return false;
        const file = /** @type {RegExp | null} */ (SSH_TYPES[name]);
        return (
          file === null ||
          (symbol.declarations ?? []).some((/** @type {any} */ declaration) =>
            file.test(declaration.getSourceFile().fileName),
          )
        );
      });
    };

    return {
      ImportDeclaration(node) {
        if (!CHILD_PROCESS.test(String(node.source.value))) return;
        for (const specifier of node.specifiers) {
          if (specifier.type !== 'ImportSpecifier') childProcessModules.add(specifier.local.name);
          else if (
            SHELL_FUNCTIONS.has(
              specifier.imported.type === 'Identifier'
                ? specifier.imported.name
                : String(specifier.imported.value),
            )
          )
            shellFunctions.add(specifier.local.name);
        }
      },
      CallExpression(node) {
        const { callee } = node;
        const [command, argv] = node.arguments;
        if (callee.type === 'Identifier' && shellFunctions.has(callee.name)) {
          check(command, `the command of ${callee.name}()`);
        } else if (callee.type === 'MemberExpression' && callee.property.type === 'Identifier') {
          const method = callee.property.name;
          if (
            SHELL_FUNCTIONS.has(method) &&
            callee.object.type === 'Identifier' &&
            childProcessModules.has(callee.object.name)
          )
            check(command, `the command of ${method}()`);
          else if (SSH_METHODS.has(method) && callee.object.type !== 'Super' && isSshReceiver(callee.object))
            check(command, `the remote command of ${method}()`);
        }
        // spawn('sh', ['-c', script]): the shell is the call's first argument.
        if (command?.type !== 'SpreadElement' && isPosixShell(command) && argv?.type === 'ArrayExpression') {
          if (literalString(argv.elements[0]) === '-c')
            check(argv.elements[1], `the script of ${String(literalString(command))} -c`);
        }
      },
      ArrayExpression(node) {
        node.elements.forEach((element, index) => {
          const next = node.elements[index + 1];
          // […, 'sh', '-c', script]: the shell is in the same argv.
          if (isPosixShell(element) && literalString(next) === '-c')
            check(node.elements[index + 2], `the script of ${String(literalString(element))} -c`);
          // cmd.exe's ['/d', '/s', '/c', line]
          else if (CMD_SCRIPT_FLAG.test(literalString(element) ?? '')) check(next, 'the line of cmd.exe /c');
        });
      },
    };
  },
};

export default rule;

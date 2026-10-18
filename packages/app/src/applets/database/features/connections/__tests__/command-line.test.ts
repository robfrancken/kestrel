import { describe, expect, it } from 'vitest';

import { splitCommandLine } from '../composables/command-line';

// Database 1.x §7.1 "Paste a command line…": POSIX-style quotes, nothing expanded.

describe('splitCommandLine', () => {
  it('splits on unquoted whitespace; the first word is the command', () => {
    expect(
      splitCommandLine('aws rds generate-db-auth-token  --hostname {host}\t--port {port}\n--username {user}'),
    ).toEqual({
      command: 'aws',
      args: [
        'rds',
        'generate-db-auth-token',
        '--hostname',
        '{host}',
        '--port',
        '{port}',
        '--username',
        '{user}',
      ],
    });
    expect(splitCommandLine('  op  ')).toEqual({ command: 'op', args: [] });
  });

  it('keeps single-quoted text literal', () => {
    expect(splitCommandLine(`'/Applications/My Tool/bin/tool' 'a "b" \\c $HOME'`)).toEqual({
      command: '/Applications/My Tool/bin/tool',
      args: ['a "b" \\c $HOME'],
    });
    expect(splitCommandLine(`echo 'it'\\''s'`)).toEqual({ command: 'echo', args: ["it's"] });
  });

  it('escapes only " \\ $ ` and a line break inside double quotes', () => {
    expect(splitCommandLine('echo "a \\"b\\" \\\\ \\$HOME \\` \\x \\n"')).toEqual({
      command: 'echo',
      args: ['a "b" \\ $HOME ` \\x \\n'],
    });
    expect(splitCommandLine('echo "one \\\ntwo"')).toEqual({ command: 'echo', args: ['one two'] });
  });

  it('escapes the next character outside quotes, and a backslash-newline continues the line', () => {
    expect(splitCommandLine('echo a\\ b \\"c\\" \\\\')).toEqual({
      command: 'echo',
      args: ['a b', '"c"', '\\'],
    });
    expect(splitCommandLine('aws rds \\\n  generate-db-auth-token \\\r\n --region eu')).toEqual({
      command: 'aws',
      args: ['rds', 'generate-db-auth-token', '--region', 'eu'],
    });
  });

  it('expands nothing: variables, ~ and globs stay literal', () => {
    expect(splitCommandLine('ls $HOME ~ ~/x *.txt ${PATH} $(whoami) `id` a|b; c && d')).toEqual({
      command: 'ls',
      args: ['$HOME', '~', '~/x', '*.txt', '${PATH}', '$(whoami)', '`id`', 'a|b;', 'c', '&&', 'd'],
    });
    expect(splitCommandLine('echo "$HOME" "~"')).toEqual({ command: 'echo', args: ['$HOME', '~'] });
  });

  it('gives an empty argument for empty quotes', () => {
    expect(splitCommandLine(`tool '' "" x`)).toEqual({ command: 'tool', args: ['', '', 'x'] });
  });

  it('joins adjacent quoted and unquoted parts into one word', () => {
    expect(splitCommandLine('echo a"b c"d')).toEqual({ command: 'echo', args: ['ab cd'] });
    expect(splitCommandLine(`echo --name='x y'"z"`)).toEqual({ command: 'echo', args: ['--name=x yz'] });
  });

  it('refuses an unterminated quote', () => {
    expect(splitCommandLine(`echo 'oops`)).toEqual({ error: 'unterminatedQuote' });
    expect(splitCommandLine('echo "oops')).toEqual({ error: 'unterminatedQuote' });
    expect(splitCommandLine('echo "a\\"')).toEqual({ error: 'unterminatedQuote' });
  });

  it('refuses blank input', () => {
    expect(splitCommandLine('')).toEqual({ error: 'empty' });
    expect(splitCommandLine(' \t\n ')).toEqual({ error: 'empty' });
    expect(splitCommandLine('\\\n')).toEqual({ error: 'empty' });
  });
});

import type { McpLauncher, McpSnippet } from '@suite/contracts';

// WP 5.18 plan §3.7 (MCP-7): the setup snippets Settings → Agents shows, built from the launcher main worked out
// (§3.6). They hold the command, its arguments and its environment, never the token or the pipe name: `suite-mcp`
// reads those from the data folder at each connection. User scope only, since a project's `.mcp.json` would put one
// person's paths in git. The app never edits a client's config file (Q10): the user copies a snippet.

/** A word as a POSIX shell reads it back: bare when plain, else in single quotes, a `'` written `'\''`. */
export function posixWord(word: string): string {
  return /^[\w+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;
}

/**
 * A word as PowerShell reads it back, which the Windows snippet is written for (review of #434): bare when plain, else
 * in single quotes, where nothing expands (`$x` and a backtick stay as they are) and each of PowerShell's single quotes
 * (`'` and the curly ‘ ’ ‚ ‛, which it reads the same) is doubled. A bare `--` would end the parameters of npm's
 * `claude.ps1` shim, which would drop it, so it is quoted too. PowerShell 7.3 and later pass each word on whole; a
 * Windows path can't hold `"`.
 */
export function powershellWord(word: string): string {
  if (word !== '--' && /^[\w.:\\/=+-]+$/.test(word)) return word;
  return `'${word.replace(/['\u2018-\u201b]/g, '$&$&')}'`;
}

/** Cursor's user-scope config file. */
const cursorFile = (platform: NodeJS.Platform): string =>
  platform === 'win32' ? '%USERPROFILE%\\.cursor\\mcp.json' : '~/.cursor/mcp.json';

/** The snippets for `platform`'s shell and paths: Claude Code's command, Cursor's JSON, and the generic JSON. */
export function setupSnippets(launcher: McpLauncher, name: string, platform: NodeJS.Platform): McpSnippet[] {
  const word = platform === 'win32' ? powershellWord : posixWord;
  const server = { command: launcher.command, args: launcher.args, env: launcher.env };
  const claude = [
    'claude',
    'mcp',
    'add',
    '--scope',
    'user',
    // Before --transport: -e takes every word up to the next option, so the name can't follow it.
    ...Object.entries(launcher.env).flatMap(([key, value]) => ['-e', `${key}=${value}`]),
    '--transport',
    'stdio',
    name,
    '--',
    launcher.command,
    ...launcher.args,
  ];
  const json = (servers: Record<string, unknown>): string => JSON.stringify({ mcpServers: servers }, null, 2);
  return [
    { client: 'claudeCode', kind: 'command', text: claude.map(word).join(' '), file: null },
    {
      client: 'cursor',
      kind: 'json',
      // Cursor fills in the open workspace's folder, which picks the Project (§3.1.5).
      text: json({
        [name]: { type: 'stdio', ...server, args: [...server.args, '--project', '${workspaceFolder}'] },
      }),
      file: cursorFile(platform),
    },
    { client: 'generic', kind: 'json', text: json({ [name]: server }), file: null },
  ];
}

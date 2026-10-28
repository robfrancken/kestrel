import { execFileSync } from 'node:child_process';

import { brand } from '@suite/brand';
import { McpSnippetSchema, type McpLauncher, type McpSnippet } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { setupSnippets } from '#core/mcp-bridge/snippets';

// WP 5.18 plan §3.7, acceptance 4 (MCP-7): every snippet, for every install, gives back exactly the launcher: the
// JSON parses to it, and the command line splits back into its argv as the user's shell would split it.

const name = brand.executableName;
const ENV = { ELECTRON_RUN_AS_NODE: '1' };
const script = `${name}-mcp.js`;
// A data folder with a space, a quote, a dollar sign and letters beyond ASCII.
const posixData = `/Users/Zoë O'Brien/Library/Application Support/${brand.dataFolder} $HOME`;
const winData = `C:\\Users\\Zoë O'Brien $x\\AppData\\Roaming\\${brand.dataFolder}`;

const launcher = (command: string, args: string[]): McpLauncher => ({
  command,
  args,
  env: ENV,
  temporary: false,
});

const LAUNCHERS: { install: string; platform: NodeJS.Platform; launcher: McpLauncher }[] = [
  {
    install: 'macOS',
    platform: 'darwin',
    launcher: launcher(`/Applications/${brand.name}.app/Contents/MacOS/${brand.name}`, [
      `/Applications/${brand.name}.app/Contents/Resources/mcp/${script}`,
      '--data-dir',
      posixData,
    ]),
  },
  {
    install: 'Windows, per user',
    platform: 'win32',
    launcher: launcher(`C:\\Users\\Zoë O'Brien $x\\AppData\\Local\\Programs\\${brand.name}\\${name}.exe`, [
      `C:\\Users\\Zoë O'Brien $x\\AppData\\Local\\Programs\\${brand.name}\\resources\\mcp\\${script}`,
      '--data-dir',
      winData,
    ]),
  },
  {
    install: 'Windows, per machine',
    platform: 'win32',
    launcher: launcher(`C:\\Program Files\\${brand.name}\\${name}.exe`, [
      `C:\\Program Files\\${brand.name}\\resources\\mcp\\${script}`,
      '--data-dir',
      `${winData}\\`,
    ]),
  },
  {
    // Review of #434, item 2: PowerShell expands $x and `x inside double quotes, and reads ’ as a single quote.
    install: 'Windows, a name PowerShell would read',
    platform: 'win32',
    launcher: launcher(`C:\\Users\\Zoë O’Brien \`$x\\${name}.exe`, [
      `C:\\Users\\Zoë O’Brien \`$x\\resources\\mcp\\${script}`,
      '--data-dir',
      `C:\\Users\\it's 100% ‘done’\\`,
    ]),
  },
  {
    install: 'Linux deb',
    platform: 'linux',
    launcher: launcher(`/usr/bin/${name}`, [
      `/opt/${brand.name}/resources/mcp/${script}`,
      '--data-dir',
      posixData,
    ]),
  },
  {
    install: 'Linux AppImage',
    platform: 'linux',
    launcher: launcher(`/home/dev/Apps/${brand.name} 1.0.AppImage`, [
      '-e',
      `const p=require("path");require(p.join(p.dirname(process.execPath),"resources","mcp","${script}"))`,
      '--',
      '--data-dir',
      posixData,
    ]),
  },
  {
    install: 'development',
    platform: 'darwin',
    launcher: launcher('/work/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron', [
      `/work/apps/desktop/out/mcp/${script}`,
      '--data-dir',
      '/work/.suite-dev',
    ]),
  },
];

/** Stands in for `claude`, printing its words NUL-separated; then the shell parses the command line it is given. */
const PRINT_ARGS = `claude() { for a in "$@"; do printf '%s\\0' "$a"; done; }; eval "$1"`;

/** The words a POSIX shell passes to `claude` for `command`. */
function posixArgv(command: string): string[] {
  const out = execFileSync('/bin/sh', ['-c', PRINT_ARGS, 'sh', command], {
    encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin', HOME: '/home/nobody' },
  });
  return ['claude', ...out.split('\0').slice(0, -1)];
}

/** PowerShell's single quotes: ' and the curly ‘ ’ ‚ ‛ alike, any two of them in a row standing for one. */
const PS_QUOTES = new Set(["'", '\u2018', '\u2019', '\u201a', '\u201b']);
/** What PowerShell would read as more than text in a bare word: variables, escapes, subexpressions, splats, operators. */
const PS_SPECIAL = /[$`"@(){};&|<>#,\u201c\u201d\u201e]/;

/**
 * The words PowerShell passes to `claude` for `line`, as its tokenizer reads arguments: a bare word must hold nothing
 * PowerShell would expand, and a bare `--` would end a script's parameters (npm's `claude.ps1` shim), so it fails.
 */
function powershellArgv(line: string): string[] {
  const args: string[] = [];
  let word = '';
  let quoted = false;
  let started = false;
  let bare = '';
  const end = () => {
    if (!started) return;
    if (bare === '--' && word === '--') throw new Error('A bare -- ends a script’s parameters');
    args.push(word);
    word = '';
    bare = '';
    started = false;
  };
  for (let at = 0; at < line.length; at++) {
    const char = line[at]!;
    if (quoted) {
      if (!PS_QUOTES.has(char)) word += char;
      else if (PS_QUOTES.has(line[at + 1] ?? '')) word += line[++at];
      else quoted = false;
    } else if (PS_QUOTES.has(char)) {
      quoted = true;
      started = true;
    } else if (/\s/.test(char)) end();
    else {
      if (PS_SPECIAL.test(char)) throw new Error(`PowerShell would read ${char} in a bare word`);
      word += char;
      bare += char;
      started = true;
    }
  }
  if (quoted) throw new Error('An unclosed quote');
  end();
  return args;
}

const byClient = (snippets: McpSnippet[], client: McpSnippet['client']): McpSnippet => {
  const found = snippets.find((s) => s.client === client);
  expect(found, client).toBeDefined();
  return found!;
};

describe('setupSnippets', () => {
  for (const { install, platform, launcher: l } of LAUNCHERS)
    describe(install, () => {
      const snippets = setupSnippets(l, name, platform);

      it('fits the contract, one per client, and holds no token or pipe name', () => {
        expect(snippets.map((s) => s.client)).toEqual(['claudeCode', 'cursor', 'generic']);
        for (const snippet of snippets) {
          expect(McpSnippetSchema.safeParse(snippet).success).toBe(true);
          expect(snippet.text).not.toMatch(/token|bridge\.json|\\\\\.\\pipe/i);
        }
      });

      it('the JSON gives back the launcher exactly', () => {
        const generic = JSON.parse(byClient(snippets, 'generic').text) as {
          mcpServers: Record<string, unknown>;
        };
        expect(generic.mcpServers).toEqual({ [name]: { command: l.command, args: l.args, env: l.env } });
        const cursor = byClient(snippets, 'cursor');
        expect(JSON.parse(cursor.text)).toEqual({
          mcpServers: {
            [name]: {
              type: 'stdio',
              command: l.command,
              args: [...l.args, '--project', '${workspaceFolder}'],
              env: l.env,
            },
          },
        });
        expect(cursor.file).toBe(
          platform === 'win32' ? '%USERPROFILE%\\.cursor\\mcp.json' : '~/.cursor/mcp.json',
        );
      });

      it('the Claude Code command splits back into the launcher’s argv', () => {
        const command = byClient(snippets, 'claudeCode');
        expect(command.kind).toBe('command');
        const argv = [
          'claude',
          'mcp',
          'add',
          '--scope',
          'user',
          '-e',
          'ELECTRON_RUN_AS_NODE=1',
          '--transport',
          'stdio',
          name,
          '--',
          l.command,
          ...l.args,
        ];
        if (platform === 'win32') expect(powershellArgv(command.text)).toEqual(argv);
        else if (process.platform !== 'win32') expect(posixArgv(command.text)).toEqual(argv);
      });
    });

  it('quotes for PowerShell on Windows: $x and ` stay as they are, and a quote is doubled', () => {
    const [claude] = setupSnippets(LAUNCHERS[3]!.launcher, name, 'win32');
    expect(claude!.text).toBe(
      `claude mcp add --scope user -e ELECTRON_RUN_AS_NODE=1 --transport stdio ${name} '--' ` +
        `'C:\\Users\\Zoë O’’Brien \`$x\\${name}.exe' ` +
        `'C:\\Users\\Zoë O’’Brien \`$x\\resources\\mcp\\${script}' --data-dir ` +
        `'C:\\Users\\it''s 100% ‘‘done’’\\'`,
    );
    expect(() => powershellArgv('claude $x')).toThrow(/\$/);
    expect(() => powershellArgv('claude -- x')).toThrow(/--/);
  });

  it('writes a plain word bare', () => {
    const [claude] = setupSnippets(LAUNCHERS[6]!.launcher, name, 'darwin');
    expect(claude!.text).toBe(
      `claude mcp add --scope user -e ELECTRON_RUN_AS_NODE=1 --transport stdio ${name} -- ` +
        `/work/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron /work/apps/desktop/out/mcp/${script} ` +
        '--data-dir /work/.suite-dev',
    );
  });
});

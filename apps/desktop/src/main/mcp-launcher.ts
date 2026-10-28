import path from 'node:path';

import { brand } from '@suite/brand';
import type { McpLauncher } from '@suite/contracts';

import { isTemporaryLocation } from './cli';

// WP 5.18 plan §3.6 (MCP-7): how an agent's client starts `suite-mcp` on this computer. It runs the app's own binary as
// Node (ELECTRON_RUN_AS_NODE, VS Code's `code` route), so it needs no Node of its own and never touches main's start.
// That keeps Electron's RunAsNode fuse on, a known hardening gap: turning the fuse off later costs only a `--mcp-stdio`
// entry point (the launcher becomes `<binary> --mcp-stdio`; `runStdio` doesn't change). Main works this out once and
// hands it to the core (`--mcp-launcher`), which builds the setup snippets from it.

/** The bundle `scripts/build-mcp.mjs` writes to `out/mcp/`, shipped as `<resources>/mcp/`. */
export const MCP_SCRIPT = `${brand.executableName}-mcp.js`;

export interface McpLauncherFacts {
  platform: NodeJS.Platform;
  execPath: string;
  resourcesPath: string;
  isPackaged: boolean;
  /** `app.getAppPath()`: `apps/desktop` in development, where `out/mcp/` is built. */
  appPath: string;
  /** `$APPIMAGE` on Linux, the image file the AppImage runtime started; null otherwise. */
  appImage: string | null;
  dataDir: string;
  /** Linux: where `/usr/bin/<exe>` resolves (the deb and rpm link it), or null when it doesn't exist. */
  usrBinTarget: string | null;
}

const pathsOf = (platform: NodeJS.Platform): path.PlatformPath =>
  platform === 'win32' ? path.win32 : path.posix;

/** Where the bundle is for this run: in the resources folder, or in `out/mcp/` while developing. */
export function mcpScript(
  facts: Pick<McpLauncherFacts, 'platform' | 'isPackaged' | 'resourcesPath' | 'appPath'>,
): string {
  const paths = pathsOf(facts.platform);
  return facts.isPackaged
    ? paths.join(facts.resourcesPath, 'mcp', MCP_SCRIPT)
    : paths.join(facts.appPath, 'out', 'mcp', MCP_SCRIPT);
}

/**
 * The AppImage's loader: its mount folder changes at every start, so the client's config can't name the script. The
 * binary inside the mount finds it next to itself, and puts it where a script's path goes in argv, so the bundle reads
 * its own arguments the same way either way. `--` ends Node's options: the server's own follow.
 */
export const APPIMAGE_LOADER = [
  'const p=require("path")',
  `const f=p.join(p.dirname(process.execPath),"resources","mcp",${JSON.stringify(MCP_SCRIPT)})`,
  'process.argv.splice(1,0,f)',
  'require(f)',
].join(';');

/** How a client runs `suite-mcp` here (plan §3.6). */
export function mcpLauncher(facts: McpLauncherFacts): McpLauncher {
  const env = { ELECTRON_RUN_AS_NODE: '1' };
  const temporary = facts.platform === 'darwin' && isTemporaryLocation(facts.execPath);
  const data = ['--data-dir', facts.dataDir];
  if (facts.platform === 'linux' && facts.isPackaged && facts.appImage)
    return { command: facts.appImage, args: ['-e', APPIMAGE_LOADER, '--', ...data], env, temporary };
  const usrBin = `/usr/bin/${brand.executableName}`;
  const command =
    facts.platform === 'linux' && facts.isPackaged && facts.usrBinTarget === facts.execPath
      ? usrBin
      : facts.execPath;
  return { command, args: [mcpScript(facts), ...data], env, temporary };
}

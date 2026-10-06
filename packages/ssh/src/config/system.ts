import { readdirSync } from 'node:fs';
import os from 'node:os';

/** The parts of the machine that ssh-config resolution depends on, injectable so every OS is unit-tested anywhere. */
export interface SshSystem {
  platform: NodeJS.Platform;
  homeDir: string;
  localUser: string;
  env: Record<string, string | undefined>;
  /** Names of the Windows named pipes (`\\.\pipe\…`); only called on Windows. */
  listPipes(): string[];
}

function localUser(): string {
  try {
    return os.userInfo().username;
  } catch {
    // os.userInfo() throws for a user without a passwd entry (some containers).
    return process.env['USER'] ?? process.env['USERNAME'] ?? '';
  }
}

export function currentSystem(): SshSystem {
  return {
    platform: process.platform,
    homeDir: os.homedir(),
    localUser: localUser(),
    env: process.env,
    listPipes: () => readdirSync('\\\\.\\pipe\\'),
  };
}

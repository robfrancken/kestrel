import type { SshSystem } from './system';

/** The Windows 10+ OpenSSH agent service's pipe, in the form ssh2 recognises as a pipe path. */
export const WINDOWS_OPENSSH_AGENT_PIPE = '\\\\.\\pipe\\openssh-ssh-agent';

/**
 * The agent `auto` and `agent` authentication use. macOS and Linux: `SSH_AUTH_SOCK`. Windows: `SSH_AUTH_SOCK` when
 * the user set it, then the OpenSSH agent service (what Windows' own ssh.exe uses), then Pageant (PuTTY 0.75+
 * publishes a `pageant.<user>.<hash>` pipe while it runs; ssh2 talks to it as 'pageant').
 */
export function detectAgent(system: SshSystem): string | null {
  const sock = system.env['SSH_AUTH_SOCK']?.trim();
  if (sock) return sock;
  if (system.platform !== 'win32') return null;
  let pipes: string[];
  try {
    pipes = system.listPipes();
  } catch {
    return null;
  }
  if (pipes.includes('openssh-ssh-agent')) return WINDOWS_OPENSSH_AGENT_PIPE;
  if (pipes.some((name) => name.toLowerCase().startsWith('pageant.'))) return 'pageant';
  return null;
}

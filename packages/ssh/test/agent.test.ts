import { describe, expect, it } from 'vitest';

import { detectAgent, WINDOWS_OPENSSH_AGENT_PIPE } from '../src/config/agent';
import type { SshSystem } from '../src/config/system';

const system = (fields: Partial<SshSystem>): SshSystem => ({
  platform: 'linux',
  homeDir: '/home/alice',
  localUser: 'alice',
  env: {},
  listPipes: () => [],
  ...fields,
});

describe('detectAgent', () => {
  it('uses SSH_AUTH_SOCK on macOS and Linux', () => {
    expect(detectAgent(system({ platform: 'darwin', env: { SSH_AUTH_SOCK: '/tmp/a' } }))).toBe('/tmp/a');
    expect(detectAgent(system({ platform: 'linux', env: { SSH_AUTH_SOCK: '/tmp/b' } }))).toBe('/tmp/b');
  });

  it('finds no agent without SSH_AUTH_SOCK on macOS and Linux', () => {
    expect(detectAgent(system({ platform: 'linux', env: { SSH_AUTH_SOCK: '  ' } }))).toBeNull();
    expect(detectAgent(system({ platform: 'darwin', listPipes: () => ['openssh-ssh-agent'] }))).toBeNull();
  });

  it('on Windows prefers SSH_AUTH_SOCK, then the OpenSSH agent pipe, then Pageant', () => {
    const both = () => ['pageant.alice.abc123', 'openssh-ssh-agent', 'other'];
    expect(
      detectAgent(
        system({ platform: 'win32', env: { SSH_AUTH_SOCK: '\\\\.\\pipe\\mine' }, listPipes: both }),
      ),
    ).toBe('\\\\.\\pipe\\mine');
    expect(detectAgent(system({ platform: 'win32', listPipes: both }))).toBe(WINDOWS_OPENSSH_AGENT_PIPE);
    expect(detectAgent(system({ platform: 'win32', listPipes: () => ['pageant.alice.abc123'] }))).toBe(
      'pageant',
    );
    expect(detectAgent(system({ platform: 'win32', listPipes: () => ['other'] }))).toBeNull();
  });

  it('on Windows treats an unreadable pipe list as no agent', () => {
    const listPipes = () => {
      throw new Error('EPERM');
    };
    expect(detectAgent(system({ platform: 'win32', listPipes }))).toBeNull();
  });

  it('names the Windows OpenSSH agent pipe as ssh2 expects it', () => {
    expect(WINDOWS_OPENSSH_AGENT_PIPE).toBe('\\\\.\\pipe\\openssh-ssh-agent');
  });
});

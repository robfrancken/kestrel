import * as ssh from '@suite/ssh';

/** The part of `@suite/ssh` the runtime uses (spec 02 §6.5); tests replace it with a fake. */
export interface SshApi {
  resolveHops: typeof ssh.resolveHops;
  openTunnel: typeof ssh.openTunnel;
  openSshSession: typeof ssh.openSshSession;
  listConfigHosts: typeof ssh.listConfigHosts;
  readOpenSshKnownHosts: typeof ssh.readOpenSshKnownHosts;
  matchKnownHost: typeof ssh.matchKnownHost;
  fingerprintSha256: typeof ssh.fingerprintSha256;
}

export const defaultSshApi: SshApi = {
  resolveHops: (...args) => ssh.resolveHops(...args),
  openTunnel: (...args) => ssh.openTunnel(...args),
  openSshSession: (...args) => ssh.openSshSession(...args),
  listConfigHosts: (...args) => ssh.listConfigHosts(...args),
  readOpenSshKnownHosts: (...args) => ssh.readOpenSshKnownHosts(...args),
  matchKnownHost: (...args) => ssh.matchKnownHost(...args),
  fingerprintSha256: (...args) => ssh.fingerprintSha256(...args),
};

import { suiteError, type SuiteErrorException } from '@suite/contracts';
import type { AnyAuthMethod, AuthenticationType, AuthHandlerMiddleware, NextAuthHandler } from 'ssh2';

import type { ResolvedSshHop, SshTunnelOptions } from '../types';
import { keyboardPrompt } from './keyboard';
import { loadPrivateKey } from './keys';

export interface AuthOptions {
  /** Index into the tunnel's hops, passed back to the callbacks. */
  hop: number;
  resolved: ResolvedSshHop;
  getSecret: SshTunnelOptions['getSecret'];
  keyboardInteractive: SshTunnelOptions['keyboardInteractive'];
  debug: (message: string) => void;
}

type Step = { kind: 'agent' } | { kind: 'key'; file: string } | { kind: 'keyboard' } | { kind: 'password' };

/** The wire method a step uses: the server lists `publickey` for agent and key alike. */
const WIRE: Record<Step['kind'], AuthenticationType> = {
  agent: 'publickey',
  key: 'publickey',
  keyboard: 'keyboard-interactive',
  password: 'password',
};

/**
 * What each auth setting tries, in order. `auto` is OpenSSH's order: agent → key files → keyboard-interactive →
 * password. A keys-only hop keeps the agent and key files of that order and nothing else.
 */
function plan(hop: ResolvedSshHop): Step[] {
  const steps = planned(hop);
  return hop.keysOnly === true ? steps.filter((step) => step.kind === 'agent' || step.kind === 'key') : steps;
}

function planned(hop: ResolvedSshHop): Step[] {
  const agent: Step[] = hop.agent === null ? [] : [{ kind: 'agent' }];
  const keys: Step[] = hop.keyFiles.map((file) => ({ kind: 'key', file }));
  switch (hop.auth) {
    case 'auto':
      return [...agent, ...keys, { kind: 'keyboard' }, { kind: 'password' }];
    case 'agent':
      return agent;
    case 'key':
      return keys;
    case 'password':
      return [{ kind: 'password' }];
    case 'keyboardInteractive':
      return [{ kind: 'keyboard' }];
  }
}

export const hopLabel = (hop: number, resolved: ResolvedSshHop) =>
  `hop ${hop + 1} (${resolved.user}@${resolved.host}:${resolved.port})`;

/**
 * An ssh2 `authHandler` for one hop. Secrets are requested only when their method is actually attempted: the
 * password when every earlier method failed and the server still offers `password`, a passphrase only for an
 * encrypted key about to be tried. Agent forwarding is never requested (that is a channel option ssh2 only uses
 * when asked).
 */
export function createAuthHandler(options: AuthOptions): {
  handler: AuthHandlerMiddleware;
  tried(): string[];
  failure(): SuiteErrorException;
} {
  const { hop, resolved, debug } = options;
  const steps = plan(resolved);
  const tried: string[] = [];
  const notes: string[] = [];
  if (resolved.auth === 'agent' && resolved.agent === null) notes.push('no SSH agent is running');

  async function build(step: Step): Promise<AnyAuthMethod | null> {
    const username = resolved.user;
    switch (step.kind) {
      case 'agent':
        return { type: 'agent', username, agent: resolved.agent ?? '' };
      case 'key': {
        const result = await loadPrivateKey(step.file, () => options.getSecret(hop, 'passphrase'), debug);
        if (result.kind === 'skip') {
          if (result.note !== null) notes.push(result.note);
          return null;
        }
        return { type: 'publickey', username, key: result.key };
      }
      case 'keyboard':
        return {
          type: 'keyboard-interactive',
          username,
          prompt: keyboardPrompt(hop, options.keyboardInteractive, debug),
        };
      case 'password': {
        const password = await options.getSecret(hop, 'password');
        if (password === null) {
          notes.push('password: none given');
          return null;
        }
        return { type: 'password', username, password };
      }
    }
  }

  const label = (step: Step) => (step.kind === 'key' ? `publickey ${step.file}` : WIRE_LABEL[step.kind]);

  async function next(authsLeft: AuthenticationType[] | null): Promise<AnyAuthMethod | false> {
    for (let step = steps.shift(); step !== undefined; step = steps.shift()) {
      if (authsLeft !== null && !authsLeft.includes(WIRE[step.kind])) {
        debug(`${hopLabel(hop, resolved)}: server does not offer ${WIRE[step.kind]}, skipping ${step.kind}`);
        continue;
      }
      const method = await build(step);
      if (method === null) continue;
      tried.push(label(step));
      debug(`${hopLabel(hop, resolved)}: trying ${label(step)}`);
      return method;
    }
    return false;
  }

  const handler: AuthHandlerMiddleware = (authsLeft, _partialSuccess, callback: NextAuthHandler) => {
    // ssh2 accepts `false` (no more methods) although its types leave it out; authsLeft is null before the
    // server has listed its methods.
    const done = callback as unknown as (method: AnyAuthMethod | false) => void;
    next((authsLeft as AuthenticationType[] | null) ?? null).then(done, (error: unknown) => {
      notes.push(`internal error: ${error instanceof Error ? error.message : String(error)}`);
      done(false);
    });
  };

  return {
    handler,
    tried: () => [...tried],
    failure: () =>
      suiteError(
        'SSH_AUTH_FAILED',
        `Authentication failed for ${hopLabel(hop, resolved)}. Tried: ${tried.length === 0 ? 'nothing' : tried.join(', ')}` +
          (notes.length === 0 ? '' : ` (${notes.join('; ')})`),
        { data: { hop, methodsTried: [...tried] } },
      ),
  };
}

const WIRE_LABEL: Record<Exclude<Step['kind'], 'key'>, string> = {
  agent: 'agent',
  keyboard: 'keyboard-interactive',
  password: 'password',
};

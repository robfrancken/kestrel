import dns from 'node:dns';

import { suiteError } from '@suite/contracts';

import { isLoopback } from '../loopback';

// The health ladder's `*.localhost` check (sites design §7.2, §10.4): does the system resolver (getaddrinfo, which
// PHP's own HTTP calls and most CLI tools use) send a `*.localhost` name to loopback? Browsers and curl resolve such
// names themselves; this tells the ladder whether everything else does too.

const DEADLINE_MS = 2_000;
/** One or more labels, then `.localhost`. */
const LOCALHOST_NAME = /^(?:[a-z0-9-]+\.)+localhost$/i;

/**
 * True when the system resolves `name` and every address it finds is loopback; false when it finds none, any other
 * address, or no answer within 2 s. Rejects with INVALID_INPUT for a name outside `.localhost`: it resolves nothing else.
 */
export async function resolvesToLoopback(name: string): Promise<boolean> {
  if (!LOCALHOST_NAME.test(name)) throw suiteError('INVALID_INPUT', 'Only a *.localhost name can be checked');
  return new Promise((resolve) => {
    // getaddrinfo can't be cancelled: a late answer is ignored.
    const timer = setTimeout(() => resolve(false), DEADLINE_MS);
    dns.lookup(name, { all: true }, (error, addresses) => {
      clearTimeout(timer);
      resolve(
        error === null && addresses.length > 0 && addresses.every(({ address }) => isLoopback(address)),
      );
    });
  });
}

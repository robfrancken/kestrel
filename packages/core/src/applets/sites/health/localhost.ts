import { resolvesToLoopback } from '@suite/egress';

// The health ladder's `localhostNames` rung (local sites design §7.2, §10.4; plan §2 choice 12, Q7): does the system
// resolver send `*.localhost` to loopback? Browsers do it themselves; Safari and command-line tools ask the system. A
// fixed name is looked up, once per core, so no site's name ends up in a query a non-conforming resolver might forward.

export const RESOLVER_CHECK_NAME = 'resolver-check.localhost';

/** The cached answer; `renew` looks again (Check migrations and the ladder's refresh). A failed lookup is `false`. */
export function localhostNamesCheck(
  resolve: (name: string) => Promise<boolean> = resolvesToLoopback,
): (renew?: boolean) => Promise<boolean> {
  let answer: Promise<boolean> | null = null;
  return (renew = false) => {
    if (renew || answer === null) answer = resolve(RESOLVER_CHECK_NAME).catch(() => false);
    return answer;
  };
}

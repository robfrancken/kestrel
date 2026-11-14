import { z } from 'zod';

import { hasControl } from '#contracts/text';

// Secrets a Server's own timers use (deploy Phase 4 plan §3.5; monitor applet design §4.10, 2.61.0): a heartbeat's URL,
// and the monitor watcher's webhook and e-mail address. Each is taken once, write-only, under the field name `secret`
// (so the core's redactor scrubs it from anything logged by mistake), kept encrypted by the core, and written on the
// Server over stdin into a root-only file that no change set, diff, job log, record or event shows. {brand} itself
// never calls the URL or sends the mail: the Server does.

/** A URL the Server calls: the longest curl takes from its config line here. */
export const SERVER_URL_MAX_LENGTH = 2048;

const parsed = (value: string): URL | null => {
  try {
    return new URL(value);
  } catch {
    return null;
  }
};

/** An address or localhost, with or without the root's trailing dot: the Server pings its own network (Q10). */
const isLocal = (url: URL): boolean => {
  const host = url.hostname.replace(/\.$/, '');
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.startsWith('[') ||
    /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)
  );
};

/**
 * `shape` with a URL the Server calls, as `secret` so the core's redactor scrubs it wherever it is logged by mistake
 * (as deploy.env.set's values): https, with no user, password or fragment, and none of `"`, `\`, whitespace or a
 * control character, so it fits curl's config line as written. An address or localhost only with `onMyNetwork`.
 */
export const withServerUrlSecret = <T extends z.ZodRawShape>(shape: T) =>
  z
    .strictObject({
      ...shape,
      secret: z
        .string()
        .max(SERVER_URL_MAX_LENGTH)
        .refine((value) => !/["\\\s]/.test(value) && !hasControl(value), 'No quotes, backslashes or spaces')
        .refine((value) => {
          const url = parsed(value);
          return (
            url !== null &&
            url.protocol === 'https:' &&
            url.username === '' &&
            url.password === '' &&
            url.hash === '' &&
            !value.includes('#')
          );
        }, 'An https URL with no user, password or fragment'),
      onMyNetwork: z.boolean().default(false),
    })
    .refine((params) => {
      const { secret, onMyNetwork } = params as { secret: string; onMyNetwork: boolean };
      const value = parsed(secret);
      return value === null || onMyNetwork || !isLocal(value);
    }, 'An address or localhost: say it is on your network');

/**
 * `shape` with an e-mail address the Server's own sendmail writes to, as `secret`: one plain address, no display name
 * and nothing a mail header could be bent with.
 */
export const withServerEmailSecret = <T extends z.ZodRawShape>(shape: T) =>
  z.strictObject({
    ...shape,
    secret: z
      .email()
      .max(254)
      .refine((value) => !/["\\\s<>,;]/.test(value) && !hasControl(value), 'One plain address'),
  });

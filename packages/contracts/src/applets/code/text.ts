import { z } from 'zod';

// Not exported from the package: the byte bounds the code applet's text fields share.

/** A string of at most `maxBytes` in UTF-8, so a bound holds for every script, not just ASCII. */
export function utf8Text(maxBytes: number, what: string) {
  return z
    .string()
    .refine(
      (text) => new TextEncoder().encode(text).length <= maxBytes,
      `${what} may be at most ${maxBytes} bytes`,
    );
}

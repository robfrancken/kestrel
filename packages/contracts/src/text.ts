import { z } from 'zod';

// Not exported from the package: the byte bounds that text fields share.

/** True when `text` holds a control character (C0 or DEL): never part of a name, a ref or a one-line command. */
export function hasControl(text: string): boolean {
  return [...text].some((char) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f);
}

/** A string of at most `maxBytes` in UTF-8, so a bound holds for every script, not just ASCII. */
export function utf8Text(maxBytes: number, what: string) {
  return z
    .string()
    .refine(
      (text) => new TextEncoder().encode(text).length <= maxBytes,
      `${what} may be at most ${maxBytes} bytes`,
    );
}

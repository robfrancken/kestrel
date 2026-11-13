import { suiteError } from '@suite/contracts';

// The monitor applet's stand-in until WP 16.6 (monitor applet design §4.13, WP 16.1): nothing is watched, so every
// list is empty and every server, group or alert id is NOT_FOUND, as the core answers for an unwatched one.

/** NOT_FOUND for an id this mock doesn't watch or hold. */
export function notFound(what: 'server' | 'error group' | 'alert', id: string): never {
  throw suiteError('NOT_FOUND', `No watched ${what} ${id}`);
}

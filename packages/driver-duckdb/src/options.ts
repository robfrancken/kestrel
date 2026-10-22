import { suiteError } from '@suite/contracts';

// The `options.*` fields' values (WP 5.4): `create` is the only one.

const TRUE_WORDS = new Set(['1', 'true', 'on', 'yes']);
const FALSE_WORDS = new Set(['0', 'false', 'off', 'no']);

/** A boolean option's value; `fallback` when it is unset or empty. INVALID_INPUT otherwise. */
export function flag(value: string | undefined, fallback: boolean, name: string): boolean {
  const word = value?.trim().toLowerCase() ?? '';
  if (word === '') return fallback;
  if (TRUE_WORDS.has(word)) return true;
  if (FALSE_WORDS.has(word)) return false;
  throw suiteError('INVALID_INPUT', `The option ${name} must be true or false`);
}

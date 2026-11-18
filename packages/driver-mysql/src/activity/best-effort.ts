import { isSuiteError } from '@suite/contracts';

/**
 * A catalog read that answers `fallback` when the server refuses it (a missing privilege, a table the version lacks);
 * a lost connection still throws.
 */
export async function bestEffort<T>(read: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (isSuiteError(error) && error.code === 'QUERY_ERROR') return fallback;
    throw error;
  }
}

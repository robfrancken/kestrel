import { suiteError } from '@suite/contracts';
import type { z } from 'zod';

/** INVALID_INPUT naming the first issue's path (or `what`), never its value. */
export function invalidInput(what: string, error: z.ZodError): Error {
  const issue = error.issues[0];
  const where = issue === undefined || issue.path.length === 0 ? what : issue.path.join('.');
  return suiteError('INVALID_INPUT', `${where}: ${issue?.message ?? 'invalid'}`);
}

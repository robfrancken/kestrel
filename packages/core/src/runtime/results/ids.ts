import { randomUUID } from 'node:crypto';

/** A new, unguessable result id. */
export function newResultId(): string {
  return `res_${randomUUID()}`;
}

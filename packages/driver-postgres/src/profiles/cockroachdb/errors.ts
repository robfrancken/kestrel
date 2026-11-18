import { SuiteErrorException, toPlainSuiteError } from '@suite/contracts';

import { mapPostgresError } from '#driver-postgres/errors';

// CockroachDB's errors (WP 5.6 plan §2.2): Postgres's mapping, with two differences.
// - A serializable transaction CockroachDB asks to retry (40001, "restart transaction") is worth running again.
// - A cancel from another session says only "query execution canceled", without Postgres's "due to user request";
//   only a timeout names one ("… due to statement timeout").

const RETRY_HINT = 'CockroachDB asked for this transaction to be retried. Run it again.';

export function mapCockroachError(
  error: unknown,
  statement: string,
  cancelRequested = false,
): SuiteErrorException {
  const mapped = mapPostgresError(error, statement, cancelRequested);
  if (mapped.engineCode === '40001')
    return new SuiteErrorException({
      ...toPlainSuiteError(mapped),
      code: 'QUERY_ERROR',
      retryable: true,
      hint: RETRY_HINT,
    });
  if (mapped.code === 'TIMEOUT' && mapped.engineCode === '57014' && !/timeout/i.test(mapped.message))
    return new SuiteErrorException({ ...toPlainSuiteError(mapped), code: 'CANCELLED' });
  return mapped;
}

import { createHash } from 'node:crypto';
import path from 'node:path';

import { suiteError, isSuiteError, toSuiteError, type ConfirmationRequired } from '@suite/contracts';
import { classify, opensFiles } from '@suite/sql-tools';

import { opensFilesError } from '#core/runtime/safety/rules';
import type { CoreServices, InternalSessionKey, OriginPort } from '#core/services';
import { closeSessionOnAbort, ensureOpen, jobSession, plural, throwIfCancelled } from '../common';
import {
  checkFileText,
  fileStatements,
  moreStatementsNotShown,
  summarizeSqlFile,
  type SqlFileSummary,
} from './summary';

// transfer.runSqlFile (WP 2.5 item 4): the confirmation covers the first 1,000 statements and its token is bound to the
// file's path, size and modification time; then every statement runs in order on the job session. A file that isn't
// valid UTF-8 runs nothing: the summary reads the first statements, and the job reads the rest before the first runs.

/** Errors listed in the job summary. */
export const LISTED_ERRORS = 20;

export interface RunSqlFileParams {
  connectionId: string;
  database: string | null;
  filePath: string;
  stopOnError: boolean;
  confirmationToken?: string;
}

/** The gate's session key: a token confirms this file at this size and modification time only. */
function fileKey(filePath: string, summary: SqlFileSummary): InternalSessionKey {
  const identity = JSON.stringify([path.resolve(filePath), summary.size, summary.mtimeMs]);
  return `job:sqlfile:${createHash('sha256').update(identity).digest('hex').slice(0, 24)}`;
}

const isRead = (kind: string, reasons: string[]): boolean =>
  kind === 'read' && !reasons.includes('disablesReadOnly');

export async function startRunSqlFile(
  services: CoreServices,
  params: RunSqlFileParams,
  origin: OriginPort,
): Promise<{ jobId: string } | ConfirmationRequired> {
  const { connectionId, filePath, stopOnError } = params;
  await ensureOpen(services, connectionId, origin);
  const dialect = services.connections.dialect(connectionId).sqlToolsDialect;
  const summary = await summarizeSqlFile(filePath, dialect);
  const readOnly = services.safety.effectiveLevel(connectionId).level === 'readOnly';
  const statements =
    summary.complete || readOnly
      ? summary.statements
      : [...summary.statements, moreStatementsNotShown(summary.statements.length)];
  const gate = await services.safety.check({
    connectionId,
    sessionKey: fileKey(filePath, summary),
    statements,
    origin: 'sqlFile',
    ...(params.confirmationToken === undefined ? {} : { confirmationToken: params.confirmationToken }),
  });
  if ('status' in gate) return gate;
  // The job keeps numbers only: the summary's statements can be large.
  const { size, complete } = summary;
  const summarized = summary.statements.length;

  const info = services.jobs.start(
    'runSqlFile',
    { connectionId, title: `Run ${path.basename(filePath)}`, origin },
    async (job) => {
      if (!complete) {
        job.progress({ processed: 0, total: size, unit: 'bytes', message: 'Checking the file is UTF-8' });
        await checkFileText(filePath, job.signal);
      }
      // At readOnly the gate saw the first statements only, so every later one must read too.
      const session = await jobSession(services, connectionId, job, params.database);
      const release = closeSessionOnAbort(services, connectionId, job);
      const errors: { line: number; message: string }[] = [];
      let index = 0;
      const report = (bytes: number) =>
        job.progress({
          processed: bytes,
          total: size,
          unit: 'bytes',
          message: `${plural(index, 'statement')} run`,
        });
      try {
        for await (const { range, line, bytes } of fileStatements(filePath, dialect)) {
          throwIfCancelled(job.signal);
          index++;
          // The gate refuses these at every level, but it saw only the first statements, each cut short.
          if (opensFiles(range.text, dialect)) throw opensFilesError(dialect, `Line ${line}: `);
          if (readOnly && index > summarized) {
            const c = classify(range.text, dialect);
            if (!isRead(c.kind, c.reasons))
              throw suiteError('READ_ONLY_VIOLATION', `Line ${line}: this connection is read-only`);
          }
          try {
            await session.execute(range.text, {
              origin: 'sqlFile',
              signal: job.signal,
              batchSize: 1000,
              onColumns: () => undefined,
              onRows: () => Promise.resolve(),
            });
          } catch (error) {
            throwIfCancelled(job.signal);
            const failure = toSuiteError(error);
            if (stopOnError)
              throw suiteError(failure.code, `Statement ${index} (line ${line}) failed: ${failure.message}`, {
                ...failure,
                data: { ...failure.data, executedStatements: index - 1, line },
              });
            errors.push({ line, message: failure.message });
            services.logger.warn('A statement in a SQL file failed', {
              jobId: job.jobId,
              line,
              code: isSuiteError(error) ? error.code : undefined,
            });
          }
          report(bytes);
        }
      } finally {
        release();
      }
      report(size);
      let text = `${plural(index, 'statement')} run`;
      if (errors.length > 0) {
        text += `, ${errors.length} failed:`;
        for (const e of errors.slice(0, LISTED_ERRORS)) text += `\nLine ${e.line}: ${e.message}`;
        if (errors.length > LISTED_ERRORS) text += `\n…and ${errors.length - LISTED_ERRORS} more`;
      }
      return { summary: text };
    },
  );
  return { jobId: info.jobId };
}

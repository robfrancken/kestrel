import { describe, expect, it } from 'vitest';

import { parseJobOutcome, type JobOutcome } from '#core/applets/deploy/jobs/protocol';
import { EMAIL_NOT_STORED, endState, jobError, withoutEmail } from '#core/applets/deploy/jobs/records';

// How a job's end is worded (review of #284, PR 9b): a revert that couldn't restore the files, or restored them but
// failed their check or the reload, says so; "nothing was written" only when nothing was.

const job = { serverName: 'web-1', area: 'site' } as const;
const outcome = (fields: Partial<JobOutcome>): JobOutcome => ({
  result: 'failed',
  failedStep: 'validate',
  exitCode: 1,
  reverted: false,
  reason: null,
  revert: null,
  ...fields,
});

describe('withoutEmail (review of #293)', () => {
  it('masks the email in any case, and certbot’s --email argument whether the email is known or not', () => {
    expect(withoutEmail('account OPS@Example.COM is not valid', 'ops@example.com')).toBe(
      `account ${EMAIL_NOT_STORED} is not valid`,
    );
    const line = '$ certbot certonly --email ops@example.com --email=ops@example.com --agree-tos';
    const masked = `$ certbot certonly --email ${EMAIL_NOT_STORED} --email=${EMAIL_NOT_STORED} --agree-tos`;
    expect(withoutEmail(line, null)).toBe(masked);
    expect(withoutEmail(line, 'ops@example.com')).toBe(masked);
    expect(withoutEmail('--EMAIL\tops@example.com', null)).toBe(`--EMAIL\t${EMAIL_NOT_STORED}`);
    expect(withoutEmail('no email here --emails x', null)).toBe('no email here --emails x');
  });
});

describe('a job’s outcome', () => {
  it('reads the revert from job.status, and none from a status that predates it', () => {
    expect(parseJobOutcome({ ...outcome({}), revert: 'checkFailed' })?.revert).toBe('checkFailed');
    const older: Record<string, unknown> = { ...outcome({}) };
    delete older['revert'];
    expect(parseJobOutcome(older)?.revert).toBeNull();
    expect(parseJobOutcome({ ...outcome({}), revert: 'sometimes' })).toBeNull();
  });

  it('says the files were restored when they were', () => {
    const restored = outcome({ reverted: true, revert: 'restored' });
    expect(endState(restored)).toBe('reverted');
    expect(jobError(job, restored)?.message).toBe('validate exited with code 1, and the files were restored');
  });

  it('says the restored files failed their check, so nothing was reloaded', () => {
    const error = jobError(job, outcome({ reverted: true, revert: 'checkFailed' }));
    expect(error?.message).toBe(
      'validate exited with code 1. The files were restored, but they failed their check, so nothing was reloaded',
    );
    expect(error?.hint).toContain('web-1');
  });

  it('says reloading the restored files failed', () => {
    expect(
      jobError(job, outcome({ failedStep: 'reload', reverted: true, revert: 'reloadFailed' }))?.message,
    ).toBe('reload exited with code 1. The files were restored, but reloading them failed');
  });

  it('says loudly when the files could not be restored, cancelled or not', () => {
    const failed = outcome({ revert: 'restoreFailed' });
    expect(endState(failed)).toBe('failed');
    expect(jobError(job, failed)).toMatchObject({
      code: 'TOOL_FAILED',
      message:
        'validate exited with code 1, and restoring the files failed: some may still hold the new text',
    });
    const cancelled = outcome({
      result: 'cancelled',
      failedStep: null,
      exitCode: null,
      revert: 'restoreFailed',
    });
    expect(endState(cancelled)).toBe('cancelled');
    expect(jobError(job, cancelled)?.message).toBe(
      'The job was cancelled, and restoring the files failed: some may still hold the new text',
    );
    expect(jobError(job, outcome({ result: 'cancelled', failedStep: null, revert: 'restored' }))).toBeNull();
  });

  it('says nothing was written only when nothing was', () => {
    const before = jobError(job, outcome({ failedStep: 'verify', reason: 'changedSincePlan' }));
    expect(before).toMatchObject({ data: { reason: 'changedSincePlan' } });
    expect(before?.message).toContain('nothing was written');
    const midway = jobError(
      job,
      outcome({ failedStep: 'files', reason: 'changedSincePlan', reverted: true, revert: 'restored' }),
    );
    // Not the changedSincePlan refusal, which the Server page words as "Nothing was written".
    expect(midway).toMatchObject({ code: 'TOOL_FAILED' });
    expect(midway?.data).toBeUndefined();
    expect(midway?.message).toBe(
      'A file changed on web-1 while these changes were written: the files written before it were restored',
    );
    const unrestored = jobError(
      job,
      outcome({ failedStep: 'files', reason: 'changedSincePlan', revert: 'restoreFailed' }),
    );
    expect(unrestored?.message).toBe(
      'A file changed on web-1 while these changes were written, and restoring the files failed: some may still hold the new text',
    );
  });

  // Monitor applet design §4.9: an upgrade's job simulates it again first, and stops on any difference.
  it('says the updates changed since the plan, and nothing was installed', () => {
    const error = jobError(
      { serverName: 'web-1', area: 'updates' },
      outcome({ failedStep: 'verify', reason: 'changedSincePlan' }),
    );
    expect(error).toMatchObject({
      code: 'INVALID_INPUT',
      message: 'The updates apt would install on web-1 changed since the plan: nothing was installed',
      data: { reason: 'changedSincePlan' },
    });
  });
});

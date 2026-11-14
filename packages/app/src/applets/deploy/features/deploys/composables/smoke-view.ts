import type {
  DeploySmokeCheck,
  SmokeCheckResult,
  SmokeCheckStatus,
  SmokeRunState,
  SmokeRunSummary,
} from '@suite/contracts';

import { liveRelease, type ServerReleases } from './releases';
import type { Tone } from './view';

// What the smoke checks show (deploy Phase 4 plan §3.1.2), as plain functions of the contract's values. A result keeps
// no text from the server (review of #394): a row count, a number or a boolean, an error's code, a value's type and an
// exception's class, each worded here from the locale.

type Translate = (key: string, values?: Record<string, unknown>) => string;

const STATUS_TONES: Readonly<Record<SmokeCheckStatus, Tone>> = {
  passed: 'success',
  failed: 'danger',
  error: 'warning',
  skipped: 'neutral',
};

const RUN_TONES: Readonly<Record<SmokeRunState, Tone>> = {
  running: 'warning',
  passed: 'success',
  failed: 'danger',
  error: 'warning',
};

export const smokeTone = (status: SmokeCheckStatus): Tone => STATUS_TONES[status];
export const smokeRunTone = (state: SmokeRunState): Tone => RUN_TONES[state];

/** `2 passed · 1 failed`: passed always, then whatever else isn't 0. */
export function smokeCounts(
  run: Pick<SmokeRunSummary, 'passed' | 'failed' | 'errors' | 'skipped'>,
  t: Translate,
): string {
  return [
    t('deploy.smoke.counts', { passed: run.passed }),
    ...(run.failed > 0 ? [t('deploy.smoke.countsFailed', { failed: run.failed })] : []),
    ...(run.errors > 0 ? [t('deploy.smoke.countsErrors', { errors: run.errors })] : []),
    ...(run.skipped > 0 ? [t('deploy.smoke.countsSkipped', { skipped: run.skipped })] : []),
  ].join(' · ');
}

/** What a check expects, in words. */
export function smokeExpectText(check: DeploySmokeCheck, t: Translate): string {
  const { expect } = check;
  if (typeof expect === 'string') return t(`deploy.smoke.expect.${expect}`);
  return t('deploy.smoke.expect.compare', {
    op: t(`deploy.smoke.op.${expect.op}`),
    value: String(expect.value),
  });
}

/** What a result kept, in words: rows and the first value, what code returned or threw, or why it didn't run. */
export function smokeResultText(result: SmokeCheckResult, t: Translate): string {
  const detail =
    result.kind === 'sql'
      ? result.errorCode === null
        ? null
        : t('deploy.smoke.result.errorCode', { code: result.errorCode })
      : result.exception === null
        ? null
        : t('deploy.smoke.result.threw', { exception: result.exception });
  if (result.status === 'error' || result.status === 'skipped') {
    if (result.reason === 'failed' && detail !== null) return detail;
    const why = result.reason === null ? null : t(`deploy.smoke.reason.${result.reason}`);
    return [why, detail].filter((part) => part !== null).join(' · ');
  }
  if (result.kind === 'sql') {
    if (result.rows === null) return '';
    const rows =
      result.rows === 1 ? t('deploy.smoke.result.row') : t('deploy.smoke.result.rows', { rows: result.rows });
    return result.value === null
      ? rows
      : t('deploy.smoke.result.rowsValue', { rows, value: String(result.value) });
  }
  if (result.valueType === null) return detail ?? t('deploy.smoke.result.threwUnknown');
  const type = t(`deploy.smoke.valueType.${result.valueType}`);
  return result.value === null
    ? t('deploy.smoke.result.returned', { type })
    : t('deploy.smoke.result.returnedValue', { type, value: String(result.value) });
}

/** The deploy whose release is live on the Server, when this machine knows which one it was. */
export const liveDeployId = (releases: ServerReleases | null): string | null =>
  liveRelease(releases)?.deployId ?? null;

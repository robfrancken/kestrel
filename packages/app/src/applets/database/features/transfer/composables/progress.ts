import type { JobInfo } from '@suite/contracts';

// Job progress in words: "1,200 of 5,000 rows", "12.5 MB of 50 MB".

type T = (key: string, params?: Record<string, unknown>) => string;

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

export function formatBytes(bytes: number, locale: string): string {
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit++;
  }
  const digits = unit === 0 || value >= 100 ? 0 : 1;
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(value)} ${UNITS[unit]}`;
}

export function formatProgress(
  job: Pick<JobInfo, 'processed' | 'total' | 'unit'>,
  t: T,
  locale: string,
): string {
  const amount = (n: number): string =>
    job.unit === 'bytes' ? formatBytes(n, locale) : new Intl.NumberFormat(locale).format(n);
  const unit = job.unit === 'bytes' ? '' : t(`transfer.unit.${job.unit}`);
  return job.total === null
    ? t('transfer.jobs.progressOpen', { processed: amount(job.processed), unit })
    : t('transfer.jobs.progress', { processed: amount(job.processed), total: amount(job.total), unit });
}

/** 0–100, or null when the total is unknown. */
export function percent(job: Pick<JobInfo, 'processed' | 'total'>): number | null {
  if (job.total === null || job.total <= 0) return null;
  return Math.min(100, Math.round((job.processed / job.total) * 100));
}

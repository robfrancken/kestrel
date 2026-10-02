import { ftError } from '@freetable/contracts';

/** Waits `ms`, or rejects with CANCELLED as soon as `signal` aborts. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(ftError('CANCELLED', 'Cancelled'));
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(ftError('CANCELLED', 'Cancelled'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

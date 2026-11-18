import type { SuiteError } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { harness, signIn, type Harness } from './helpers';

// Review design §3.13: a token never reaches a log line, an error's message, detail or data, or an event; nor does a
// URL or header that could carry one.

let h: Harness;
afterEach(async () => h.close());

const TOKEN = 'ghp_redactme123';

async function failure(run: () => Promise<unknown>): Promise<unknown> {
  return run().then(
    () => {
      throw new Error('Expected a failure');
    },
    (error: unknown) => error,
  );
}

describe('redaction', () => {
  it('keeps a refused token out of the error and the logs', async () => {
    h = await harness();
    const error = await failure(() =>
      h.service.addToken({ kind: 'github', host: 'github.com', token: `bad${TOKEN}` }),
    );
    expect(error).toMatchObject({ code: 'AUTH_FAILED' });
    const text = JSON.stringify([error, (error as Error).message, h.logs, h.broadcasts]);
    expect(text).not.toContain(TOKEN);
    expect(text).not.toMatch(/Bearer|Authorization|127\.0\.0\.1/i);
  });

  it('keeps tokens, headers and URLs out of every request error', async () => {
    h = await harness();
    const id = await signIn(h);
    const pasted = await h.service.addToken({ kind: 'github', host: 'github.com', token: TOKEN });
    const errors: unknown[] = [];
    for (const [status, body] of [
      [403, { message: 'Resource not accessible by integration' }],
      [404, { message: 'Not Found' }],
      [422, { message: 'Validation Failed' }],
      [503, { message: 'Service unavailable' }],
      // Last: a refused token marks the account expired, so nothing more is sent.
      [401, { message: 'Bad credentials' }],
    ] as const) {
      h.fake.respondNext({ path: '/repos/acme/shop' }, { status, body });
      errors.push(
        await failure(() =>
          h.service.request(
            pasted.id,
            { method: 'GET', path: '/repos/acme/shop', reason: 'api' },
            AbortSignal.timeout(5_000),
          ),
        ),
      );
    }
    expect(errors.map((e) => (e as { code: string }).code)).toEqual([
      'REMOTE_FORBIDDEN',
      'NOT_FOUND',
      'INVALID_INPUT',
      'IO_ERROR',
      'AUTH_FAILED',
    ]);
    expect(errors[0]).toMatchObject({
      detail: 'Resource not accessible by integration',
      data: { reason: 'permission' },
    });
    const text = JSON.stringify([
      errors,
      errors.map((e) => (e as Error).message),
      h.logs,
      h.broadcasts,
      h.routed,
    ]);
    expect(text).not.toContain(TOKEN);
    expect(text).not.toMatch(/ghu_fake|ghr_fake|Bearer|\/repos\/acme|127\.0\.0\.1/);
    expect(id).not.toBe(pasted.id);
  });

  it('says GitHub is unreachable without naming the URL', async () => {
    h = await harness();
    const pasted = await h.service.addToken({ kind: 'github', host: 'github.com', token: TOKEN });
    await h.fake.close();
    const error = await failure(() =>
      h.service.request(
        pasted.id,
        { method: 'GET', path: '/user', reason: 'api' },
        AbortSignal.timeout(5_000),
      ),
    );
    // 02 §5.az: the host and port it was going to (the harness's API runs locally), never the path.
    expect(error).toMatchObject({ code: 'CONNECTION_REFUSED', retryable: true, data: { host: '127.0.0.1' } });
    expect(Object.keys((error as SuiteError).data ?? {}).sort()).toEqual(['host', 'port']);
    expect(JSON.stringify([error, (error as Error).message])).not.toMatch(/\/user|ghp_/);
  });
});

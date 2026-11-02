import { describe, expect, it } from 'vitest';

import { openClient } from '../src/client';
import { endpointOf } from '../src/endpoint';
import { clickhouseError } from '../src/errors';
import { OWNED_SETTINGS } from '../src/session';
import { serverParams } from './servers';

// WP 5.5 Task 3.4 against ClickHouse 26.8 (the dev run): the server's layer of a read-only session, with the driver's
// layer 1 bypassed by calling the client directly, and the dev-run check of plan §2.11: whether readonly = 1 can go in
// the same request as the driver's own settings. The answer is recorded in the test's output for the PR and §11.

const clientOf = () => {
  const params = serverParams();
  return openClient(params, endpointOf(params), () => null);
};

const send = async (sql: string, settings: Record<string, string>) => {
  const answer = await clientOf().exec(sql, {
    queryId: crypto.randomUUID(),
    settings,
    signal: new AbortController().signal,
  });
  return new Response(answer.body).text();
};

describe('read-only on the server: ClickHouse 26.8', () => {
  it('refuses a write sent with readonly = 2 with READONLY (164), as READ_ONLY_VIOLATION', async () => {
    const error = await send('CREATE TABLE suite_ro_check (a UInt8) ENGINE = Memory', {
      ...OWNED_SETTINGS,
      readonly: '2',
    }).then(
      () => null,
      (e: unknown) => clickhouseError(e, { sql: null, password: null }),
    );
    expect(error).toMatchObject({ code: 'READ_ONLY_VIOLATION', engineCode: '164' });
  });

  it('records whether readonly = 1 can go with the driver’s own settings (the dev-run check)', async () => {
    const outcome = await send('SELECT 1', { ...OWNED_SETTINGS, readonly: '1' }).then(
      () => 'accepted',
      (e: unknown) => `refused: ${clickhouseError(e, { sql: null, password: null }).message}`,
    );
    // The dev run's answer to plan §2.11, for the PR and §11.
    console.info(`readonly = 1 with the driver's settings: ${outcome}`);
    expect(outcome).toMatch(/^(accepted|refused: )/);
  });
});

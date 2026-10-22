import { isSuiteError } from '@suite/contracts';
import type { DriverSession } from '@suite/driver-api';
import { afterEach, describe, expect, it } from 'vitest';

import { libsqlDescriptor } from '../src';
import { createFakeSqld, FREEZING_PROTOBUF, type FakeSqld } from './support/fake-sqld';
import { params, signal, TOKEN } from './support/params';

// What a hostile or broken server sends (the security review of #251). hrana-client 0.10.0's protobuf decoder loops
// forever on a negative field length, freezing the whole core, so the driver never asks for Hrana 3 over protobuf: it
// speaks protocol 2, whose answers are JSON. A malformed JSON answer fails the request; nothing waits on it.

let fake: FakeSqld;
const sessions: DriverSession[] = [];
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close();
  fake.close();
});

async function open(options: Parameters<typeof createFakeSqld>[0] = {}): Promise<DriverSession> {
  fake = createFakeSqld({ token: TOKEN, ...options });
  const session = await libsqlDescriptor.connect(params(fake), signal());
  sessions.push(session);
  return session;
}

const execute = (session: DriverSession, sql: string) =>
  session.execute(sql, {
    signal: signal(),
    batchSize: 100,
    onColumns: () => undefined,
    onRows: () => Promise.resolve(),
  });

const json = (body: string): Response =>
  new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });

describe('a server that offers Hrana 3 over protobuf', () => {
  it('is never asked for it: connecting and running use protocol 2 over JSON only', async () => {
    const session = await open({ offerProtobuf: true });
    await expect(execute(session, 'SELECT 1')).resolves.toMatchObject({ returnedRows: true });
    expect(fake.requests.length).toBeGreaterThan(0);
    for (const request of fake.requests) {
      expect(new URL(request.url).pathname).toBe('/v2/pipeline');
      expect(request.method).toBe('POST');
      expect(request.headers['content-type']).toBe('application/json');
    }
  });
});

describe('a malformed answer', () => {
  const answers: Record<string, () => Response> = {
    'truncated JSON': () => json('{"baton":"1.1","base_url":null,"results":[{"type":"ok","respo'),
    'the bytes that freeze the protobuf decoder': () =>
      new Response(FREEZING_PROTOBUF, {
        headers: { 'content-type': 'application/x-protobuf' },
      }),
    'JSON null': () => json('null'),
    'a JSON array': () => json('[]'),
    'results that are not a list': () => json('{"baton":null,"results":7}'),
    'too few results': () => json('{"baton":"1.1","results":[]}'),
    'a baton that is not a string': () =>
      json('{"baton":5,"results":[{"type":"ok","response":{"type":"close"}}]}'),
    'a response of the wrong type': () =>
      json('{"baton":"1.1","results":[{"type":"ok","response":{"type":"close"}}]}'),
    'an execute result with bad columns': () =>
      json(
        '{"baton":"1.1","results":[{"type":"ok","response":{"type":"execute","result":{"cols":"x","rows":[]}}}]}',
      ),
  };

  for (const [name, answer] of Object.entries(answers))
    it(`fails the statement with an error, without hanging: ${name}`, { timeout: 3000 }, async () => {
      const session = await open();
      fake.replyNext(answer());
      const error = await execute(session, 'SELECT 1').then(
        () => null,
        (e: unknown) => e,
      );
      expect(isSuiteError(error)).toBe(true);
      expect(JSON.stringify(error) + String((error as Error).message)).not.toContain(TOKEN);
      // Outside a transaction the session goes on, on a new stream.
      await expect(execute(session, 'SELECT 1')).resolves.toMatchObject({ returnedRows: true });
    });

  it('fails connecting with an error, without hanging', { timeout: 3000 }, async () => {
    fake = createFakeSqld({ token: TOKEN });
    fake.replyNext(json('{"baton":"1.1","results":[{"type":"ok"'));
    const error = await libsqlDescriptor.connect(params(fake), signal()).then(
      () => null,
      (e: unknown) => e,
    );
    expect(isSuiteError(error)).toBe(true);
  });
});

import type { CodeValueNode } from '@suite/contracts';
import { describe, expect, it, vi } from 'vitest';

import { codeOutcome, runSmokeCode, type SeenRun } from '#core/applets/code/smoke';
import type { Runner } from '#core/applets/code/runners/types';
import type { ServerTarget } from '#core/applets/code/runners/server';
import { fakeProcess, W1 } from './fake-runs';

// Deploy Phase 4 plan §3.1.3 (DEPLOY-38, a lane amendment into code, Q14): code's smoke runner, always at readOnly.
// What a snippet returned comes back as its type, a number or a boolean, and whether PHP reads it as true; what it
// threw as its class only. A write the loader refused, a run read-only couldn't be enforced on, a lost connection and a
// timeout are errors. No text leaves this seam.

const seen = (patch: Partial<SeenRun>): SeenRun => ({
  result: null,
  exception: null,
  statuses: ['started', 'complete'],
  timedOut: false,
  startFailed: null,
  ...patch,
});
const result = (node: CodeValueNode) => codeOutcome(seen({ result: node }));

describe('what a snippet returned', () => {
  it('keeps the type, a number or a boolean, and PHP’s truthiness; never text', () => {
    expect(result({ type: 'int', value: '42' })).toEqual({
      kind: 'value',
      valueType: 'int',
      value: 42,
      truthy: true,
    });
    expect(result({ type: 'int', value: '0' })).toMatchObject({ value: 0, truthy: false });
    expect(result({ type: 'bool', value: false })).toMatchObject({
      valueType: 'bool',
      value: false,
      truthy: false,
    });
    expect(result({ type: 'float', value: 'NAN' })).toMatchObject({
      valueType: 'float',
      value: null,
      truthy: true,
    });
    expect(result({ type: 'string', value: 'alice@example.com', length: 17, truncated: false })).toEqual({
      kind: 'value',
      valueType: 'string',
      value: null,
      truthy: true,
    });
    expect(result({ type: 'string', value: '0', length: 1, truncated: false })).toMatchObject({
      truthy: false,
    });
    expect(result({ type: 'array', count: 0, list: true, items: [], truncated: false })).toMatchObject({
      valueType: 'array',
      truthy: false,
    });
    expect(result({ type: 'null' })).toMatchObject({ valueType: 'null', value: null, truthy: false });
    expect(result({ type: 'int', value: '99999999999999999999' })).toMatchObject({
      value: null,
      truthy: true,
    });
  });

  it('reads any object as an object, and true', () => {
    expect(
      result({ type: 'date', class: 'Carbon\\Carbon', iso: '2026-10-28T10:00:00Z', timezone: 'UTC' }),
    ).toMatchObject({ valueType: 'object', truthy: true });
  });
});

describe('what went wrong', () => {
  it('keeps what it threw by its class, never the message', () => {
    expect(
      codeOutcome(seen({ exception: 'Illuminate\\Database\\QueryException', statuses: ['started'] })),
    ).toEqual({
      kind: 'exception',
      exception: 'Illuminate\\Database\\QueryException',
    });
    expect(codeOutcome(seen({ exception: 'not a class; drop table', statuses: ['started'] }))).toEqual({
      kind: 'exception',
      exception: null,
    });
  });

  it('errors on a refused write, no way to be read-only, a lost connection, a timeout, or no ending', () => {
    expect(
      codeOutcome(seen({ statuses: ['started', 'readOnlyBlocked'], exception: 'RuntimeException' })),
    ).toEqual({ kind: 'error', reason: 'refusedWrite', exception: 'RuntimeException' });
    expect(codeOutcome(seen({ statuses: ['readOnlyUnavailable'] }))).toMatchObject({
      kind: 'error',
      reason: 'readOnlyUnavailable',
    });
    expect(codeOutcome(seen({ startFailed: 'sshFailed', statuses: [] }))).toMatchObject({
      kind: 'error',
      reason: 'connectionFailed',
    });
    expect(codeOutcome(seen({ timedOut: true }))).toMatchObject({ kind: 'error', reason: 'timeout' });
    expect(codeOutcome(seen({ statuses: ['started', 'bootFailed'] }))).toMatchObject({ reason: 'failed' });
    expect(codeOutcome(seen({ statuses: ['started'] }))).toMatchObject({ kind: 'error', reason: 'failed' });
  });
});

describe('running a snippet', () => {
  const request = {
    serverId: 'srv1',
    path: '/var/www/app/current',
    code: "return config('queue.default');",
    timeoutSeconds: 30,
    origin: W1,
    signal: new AbortController().signal,
  };

  it('runs it on the Server’s current release, always at readOnly, and reads back the value', async () => {
    const process = fakeProcess();
    const start = vi.fn(() => Promise.resolve(process));
    const runner = { start } as unknown as Runner<ServerTarget>;
    const outcome = runSmokeCode(runner, request);
    const script = await process.script;
    const options = [...script.matchAll(/base64_decode\('([^']*)'\)/g)].map((match) =>
      Buffer.from(match[1] ?? '', 'base64').toString(),
    );
    expect(options[1]).toBe(request.code);
    expect(JSON.parse(options[2] ?? '{}')).toMatchObject({
      root: '/var/www/app/current',
      level: 'readOnly',
      expectWrites: null,
      rollbackOptional: false,
    });
    expect(start).toHaveBeenCalledWith(
      { kind: 'server', serverId: 'srv1', path: '/var/www/app/current' },
      expect.objectContaining({ interpreter: 'php', timeoutSeconds: 30, origin: W1 }),
    );
    await process.emit({ type: 'status', code: 'started' });
    await process.emit({ type: 'result', node: { type: 'int', value: '3' } });
    await process.emit({ type: 'status', code: 'complete' });
    process.exit(0);
    expect(await outcome).toEqual({ kind: 'value', valueType: 'int', value: 3, truthy: true });
  });

  it('refuses a snippet the lint flags as refusedWrite, before anything starts (review of #404)', async () => {
    for (const code of [
      "exec('rm -rf storage');",
      "Storage::delete('invoices/1.pdf');",
      "Mail::raw('hi', fn ($m) => $m->to('a@example.com'));",
      "Artisan::call('down');",
    ]) {
      const start = vi.fn();
      const runner = { start } as unknown as Runner<ServerTarget>;
      expect(await runSmokeCode(runner, { ...request, code }), code).toEqual({
        kind: 'error',
        reason: 'refusedWrite',
        exception: null,
      });
      expect(start).not.toHaveBeenCalled();
    }
  });

  it('stops a snippet past its time, as a timeout', async () => {
    const process = fakeProcess();
    const runner = { start: () => Promise.resolve(process) } as unknown as Runner<ServerTarget>;
    vi.useFakeTimers();
    try {
      const outcome = runSmokeCode(runner, request);
      await process.script;
      await vi.advanceTimersByTimeAsync(30_000);
      expect(process.killed).toBe(true);
      vi.useRealTimers();
      expect(await outcome).toMatchObject({ kind: 'error', reason: 'timeout' });
    } finally {
      vi.useRealTimers();
    }
  });
});

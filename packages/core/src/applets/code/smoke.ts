import { randomBytes } from 'node:crypto';
import { finished } from 'node:stream/promises';

import {
  CODE_FAILURE_STATUSES,
  SMOKE_EXCEPTION_MAX_LENGTH,
  SMOKE_EXCEPTION_PATTERN,
  type CodeStatusCode,
  type CodeValueNode,
} from '@suite/contracts';

import { runtimeInternals } from '#core/runtime/internals';
import { defineSmokeRunners, type SmokeCodeOutcome, type SmokeCodeRequest } from '#core/smoke/registry';
import { loaderOptionsFor } from './levels';
import { lint } from './lint';
import { createServerRunner, type ServerTarget } from './runners/server';
import { RunnerStartError, within, type Runner, type RunnerProcess } from './runners/types';
import { buildScript, CODE_RUN_LIMITS, newMarker } from './script';
import { createStreamParser } from './stream';

// Deploy Phase 4 plan §3.1.3 (DEPLOY-38; a lane amendment, Q14): code's smoke runner. A deploy's smoke check runs its
// snippet on the environment's Server through code's own server runner and loader, always at readOnly, so the loader
// enforces read-only per driver (query-lens §5.2) and plain PHP fails closed (readOnlyUnavailable). The recipe's
// approval is the consent to these exact snippets, so nothing here asks. What comes back keeps no text (review of
// #394): the value's type, a number or a boolean, PHP's truthiness, and an exception's class, never its message.

const INTERPRETER = 'php';
const INTERPRETER_ARGS = ['-d', 'display_errors=stderr'] as const;
/** PHP's own time limit is a backstop past the core's timer, as code runs have. */
const LOADER_EXTRA_SECONDS = 2;

/** What a run emitted that a smoke check reads: its result, the class it threw, its statuses, and how it ended. */
export interface SeenRun {
  result: CodeValueNode | null;
  exception: string | null;
  statuses: CodeStatusCode[];
  timedOut: boolean;
  startFailed: CodeStatusCode | 'failed' | null;
}

/** An exception's class when it reads as one; anything else is dropped rather than kept as text. */
const classOf = (name: string | null): string | null =>
  name !== null && name.length <= SMOKE_EXCEPTION_MAX_LENGTH && SMOKE_EXCEPTION_PATTERN.test(name)
    ? name
    : null;

/** An int the loader sent as decimal text, when it is exact as a number. */
function intOf(text: string): number | null {
  const value = Number(text);
  return Number.isSafeInteger(value) ? value : null;
}

/** A returned value as a smoke check keeps it, with PHP's truthiness. */
function valueOf(node: CodeValueNode): Extract<SmokeCodeOutcome, { kind: 'value' }> {
  const value = (valueType: 'int' | 'float' | 'bool', kept: number | boolean | null, truthy: boolean) => ({
    kind: 'value' as const,
    valueType,
    value: kept,
    truthy,
  });
  switch (node.type) {
    case 'null':
      return { kind: 'value', valueType: 'null', value: null, truthy: false };
    case 'bool':
      return value('bool', node.value, node.value);
    case 'int':
      return value('int', intOf(node.value), node.value !== '0');
    case 'float':
      return typeof node.value === 'number'
        ? value('float', node.value, node.value !== 0)
        : value('float', null, true);
    case 'string':
      return {
        kind: 'value',
        valueType: 'string',
        value: null,
        truthy: !(node.length === 0 || (node.length === 1 && node.value === '0')),
      };
    case 'array':
      return { kind: 'value', valueType: 'array', value: null, truthy: node.count > 0 };
    default:
      // Every object (a model, a collection, a date, an enum case, a closure) is true in PHP.
      return { kind: 'value', valueType: 'object', value: null, truthy: true };
  }
}

/** What a smoke check reads of a run. */
export function codeOutcome(seen: SeenRun): SmokeCodeOutcome {
  const exception = classOf(seen.exception);
  const error = (reason: Extract<SmokeCodeOutcome, { kind: 'error' }>['reason']): SmokeCodeOutcome => ({
    kind: 'error',
    reason,
    exception,
  });
  if (seen.startFailed !== null)
    return { ...error(seen.startFailed === 'sshFailed' ? 'connectionFailed' : 'failed') };
  if (seen.timedOut) return error('timeout');
  if (seen.statuses.includes('readOnlyUnavailable')) return error('readOnlyUnavailable');
  // The loader refused a write: what it threw is the refusal, not the snippet's own failure.
  if (seen.statuses.includes('readOnlyBlocked')) return error('refusedWrite');
  if (seen.statuses.some((status) => CODE_FAILURE_STATUSES.has(status))) return error('failed');
  if (seen.exception !== null) return { kind: 'exception', exception };
  if (seen.result !== null && seen.statuses.includes('complete')) return valueOf(seen.result);
  return error('failed');
}

/**
 * Runs one snippet on `<serverId>:<path>` at readOnly through `runner`; never throws for the run itself. readOnly guards
 * only the database, so a snippet code's lint flags at all (a shell call, a file write, mail, an Artisan command, a
 * dispatch) is refused as `refusedWrite` before anything starts (review of #404).
 */
export async function runSmokeCode(
  runner: Runner<ServerTarget>,
  request: Omit<SmokeCodeRequest, 'services'>,
): Promise<SmokeCodeOutcome> {
  const { serverId, path, code, timeoutSeconds, origin, signal } = request;
  if (lint(code).length > 0) return { kind: 'error', reason: 'refusedWrite', exception: null };
  const seen: SeenRun = { result: null, exception: null, statuses: [], timedOut: false, startFailed: null };
  let process: RunnerProcess;
  try {
    process = await runner.start(
      { kind: 'server', serverId, path },
      {
        interpreter: INTERPRETER,
        interpreterArgs: INTERPRETER_ARGS,
        pidToken: randomBytes(16).toString('hex'),
        timeoutSeconds,
        origin,
        signal,
      },
    );
  } catch (error) {
    seen.startFailed = error instanceof RunnerStartError ? error.status : 'failed';
    return codeOutcome(seen);
  }
  const stop = (): void => void process.kill();
  const timer = setTimeout(() => {
    seen.timedOut = true;
    stop();
  }, timeoutSeconds * 1000);
  signal.addEventListener('abort', stop, { once: true });
  const marker = newMarker();
  const parser = createStreamParser(marker, (event) => {
    if (event.type === 'result') seen.result = event.node;
    else if (event.type === 'exception') seen.exception = event.class;
    else if (event.type === 'status') seen.statuses.push(event.code);
  });
  process.stdout.on('data', (chunk: Buffer) => parser.push('stdout', chunk));
  process.stderr.on('data', (chunk: Buffer) => parser.push('stderr', chunk));
  process.stdin.end(
    buildScript(code, {
      marker,
      root: path,
      ...loaderOptionsFor('readOnly', null),
      limits: CODE_RUN_LIMITS,
      timeoutSeconds: timeoutSeconds + LOADER_EXTRA_SECONDS,
      scratchpadName: 'smoke',
    }),
  );
  try {
    await process.exited;
    await within(
      Promise.all([finished(process.stdout as never), finished(process.stderr as never)]).catch(
        () => undefined,
      ),
      1000,
    );
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
    parser.end();
  }
  return codeOutcome(seen);
}

export default defineSmokeRunners({
  code: {
    run: (request) =>
      runSmokeCode(
        createServerRunner((serverId, origin, signal) =>
          runtimeInternals(request.services).servers.open(serverId, origin, signal, 'code'),
        ),
        request,
      ),
  },
});

import { randomBytes, randomUUID } from 'node:crypto';
import { finished } from 'node:stream/promises';

import {
  CODE_FAILURE_STATUSES,
  runLevel,
  suiteError,
  type CodeRunEvent,
  type CodeRunOutcome,
  type CodeStatusCode,
} from '@suite/contracts';

import type { Protection } from '#core/runtime/protection';
import type { CoreServices, OriginPort } from '#core/services';
import type { Runner, RunnerProcess, ResolvedTarget } from './runners/types';
import { RunnerStartError, within } from './runners/types';
import { buildScript, CODE_RUN_LIMITS, newMarker } from './script';
import { createStreamParser } from './stream';
import { planRun, type CodeRunParams, type RunPlan } from './targets';

// code.run and code.cancel (run-code design §3.1, §10). Like query.run, the handler validates, asks the safety ladder
// (suite principles §4.4, risk class execute) and answers with the run id; the process starts after the response, so
// no event can reach a window before it knows the id. Every run ends with exactly one code.run.finished, its last
// event. Logs carry run ids, target kinds and outcomes, never code or output.

export interface CodeRuns {
  start(params: CodeRunParams, origin: OriginPort, signal: AbortSignal): Promise<{ runId: string }>;
  /** NOT_FOUND for an unknown or finished run, or another window's. */
  cancel(runId: string, origin: OriginPort): Promise<void>;
  /** Kills that window's runs; sends nothing more to it. */
  releaseOrigin(origin: OriginPort): void;
  closeAll(): void;
}

export type Runners = { [K in ResolvedTarget['kind']]: Runner<Extract<ResolvedTarget, { kind: K }>> };

export interface CodeRunsDeps {
  services: CoreServices;
  protection: Pick<Protection, 'requireApproval'>;
  runners: Runners;
  /** Test seams. */
  plan?: typeof planRun;
  flushMs?: number;
  /** Extra time the core gives a run past code.timeoutSeconds before it kills it. */
  graceMs?: number;
}

const FLUSH_MS = 50;
const FLUSH_BYTES = 64 * 1024;
const GRACE_MS = 2000;
/** How much longer than the core's timer PHP's own time limit runs. */
const LOADER_EXTRA_SECONDS = 2;
const INTERPRETER = 'php';
const INTERPRETER_ARGS = ['-d', 'display_errors=stderr'] as const;
/** A shell's "command not found". */
const NOT_FOUND_EXIT = 127;

interface Run {
  id: string;
  origin: OriginPort;
  abort: AbortController;
  process: RunnerProcess | null;
  /** Why the run was stopped from outside, if it was. */
  stopped: 'cancelled' | 'timeout' | null;
  /** The window is gone: nothing more is sent. */
  silent: boolean;
  done: boolean;
}

const utf8Length = (text: string): number => Buffer.byteLength(text, 'utf8');

export function createCodeRuns(deps: CodeRunsDeps): CodeRuns {
  const { services } = deps;
  const plan = deps.plan ?? planRun;
  const flushMs = deps.flushMs ?? FLUSH_MS;
  const graceMs = deps.graceMs ?? GRACE_MS;
  const runs = new Map<string, Run>();

  const stop = (run: Run, why: 'cancelled' | 'timeout' | null): Promise<void> => {
    if (run.stopped === null && why !== null) run.stopped = why;
    run.abort.abort();
    return run.process?.kill() ?? Promise.resolve();
  };

  /** Runs one planned run to its finished event. Never throws. */
  async function execute(run: Run, params: CodeRunParams, planned: RunPlan): Promise<void> {
    const started = Date.now();
    let php = planned.php;
    let failed = false;
    let exception = false;
    let complete = false;
    let sawStarted = false;
    const send = (event: CodeRunEvent): void => {
      if (!run.silent) services.events.toOrigin(run.origin, 'code.run.event', { runId: run.id, event });
    };

    // Output is merged per stream and flushed every flushMs or at FLUSH_BYTES; past the cap it is dropped.
    let pending: { stream: 'stdout' | 'stderr'; text: string } | null = null;
    let flushTimer: NodeJS.Timeout | null = null;
    let outputBytes = 0;
    let capped = false;
    const flush = (): void => {
      if (flushTimer) clearTimeout(flushTimer);
      flushTimer = null;
      if (pending) send({ type: 'output', ...pending });
      pending = null;
    };
    const status = (code: CodeStatusCode, detail?: string): void => {
      flush();
      send(detail === undefined ? { type: 'status', code } : { type: 'status', code, detail });
    };
    const forward = (event: CodeRunEvent): void => {
      if (event.type === 'output') {
        if (capped) return;
        const bytes = utf8Length(event.text);
        if (outputBytes + bytes > CODE_RUN_LIMITS.outputBytes) {
          capped = true;
          status('truncated', 'output');
          return;
        }
        outputBytes += bytes;
        if (pending && pending.stream !== event.stream) flush();
        pending = pending
          ? { ...pending, text: pending.text + event.text }
          : { stream: event.stream, text: event.text };
        if (utf8Length(pending.text) >= FLUSH_BYTES) flush();
        else flushTimer ??= setTimeout(flush, flushMs);
        return;
      }
      if (event.type === 'status') {
        if (CODE_FAILURE_STATUSES.has(event.code)) failed = true;
        if (event.code === 'complete') complete = true;
        if (event.code === 'started') {
          sawStarted = true;
          if (event.detail !== undefined) php = { version: event.detail };
        }
      }
      if (event.type === 'exception') exception = true;
      flush();
      send(event);
    };

    const finish = (outcome: CodeRunOutcome): void => {
      flush();
      run.done = true;
      runs.delete(run.id);
      if (!run.silent)
        services.events.toOrigin(run.origin, 'code.run.finished', {
          runId: run.id,
          durationMs: Date.now() - started,
          php,
          outcome,
        });
      services.logger.info('Code run finished', {
        runId: run.id,
        target: planned.target.kind,
        outcome,
      });
    };

    const { target } = planned;
    if (target.kind === 'failed') {
      status(target.status, target.detail);
      finish('failed');
      return;
    }
    const timeoutSeconds = services.store.settings.get()['code.timeoutSeconds'];
    let process: RunnerProcess;
    try {
      const runner = deps.runners[target.kind] as Runner;
      process = await runner.start(target, {
        interpreter: INTERPRETER,
        interpreterArgs: INTERPRETER_ARGS,
        pidToken: randomBytes(16).toString('hex'),
        timeoutSeconds,
        origin: run.origin,
        signal: run.abort.signal,
      });
    } catch (error) {
      if (run.stopped !== null) return finish(run.stopped);
      if (error instanceof RunnerStartError) status(error.status, error.detail);
      else
        services.logger.warn('A code run failed to start', {
          runId: run.id,
          target: target.kind,
          error: error instanceof Error ? error.name : typeof error,
        });
      finish('failed');
      return;
    }
    run.process = process;
    if (run.stopped !== null) {
      await process.kill();
      finish(run.stopped);
      return;
    }

    const timer = setTimeout(() => void stop(run, 'timeout'), timeoutSeconds * 1000 + graceMs);
    const marker = newMarker();
    const parser = createStreamParser(marker, forward);
    process.stdout.on('data', (chunk: Buffer) => parser.push('stdout', chunk));
    process.stderr.on('data', (chunk: Buffer) => parser.push('stderr', chunk));
    process.stdin.end(
      buildScript(params.code, {
        marker,
        root: planned.root,
        level: runLevel(params),
        expectWrites: null,
        limits: CODE_RUN_LIMITS,
        // PHP's own limit is a backstop past the core's timer, so a timed-out run always finishes 'timeout'.
        timeoutSeconds: timeoutSeconds + Math.ceil(graceMs / 1000) + LOADER_EXTRA_SECONDS,
        scratchpadName: planned.scratchpadName,
      }),
    );
    const exited = await process.exited;
    // The streams may still hold the last of the output when the process is gone.
    await within(
      Promise.all([finished(process.stdout as never), finished(process.stderr as never)]).catch(
        () => undefined,
      ),
      1000,
    );
    clearTimeout(timer);
    parser.end();
    if (run.stopped !== null) return finish(run.stopped);
    if (!sawStarted && !failed && exited.code === NOT_FOUND_EXIT && target.kind !== 'local') {
      status('phpNotFound');
      failed = true;
    }
    finish(failed ? 'failed' : exception ? 'exception' : complete ? 'ok' : 'failed');
  }

  return {
    async start(params, origin, signal) {
      // Fails closed until C6a teaches the loader Read-only (query-lens design §5.2).
      if (runLevel(params) === 'readOnly')
        throw suiteError('UNSUPPORTED', 'Read-only runs arrive with WP 8.6a');
      const planned = await plan(params, { services });
      if (planned.protection)
        await deps.protection.requireApproval(
          {
            applet: 'code',
            riskClass: 'execute',
            target: planned.label,
            context: planned.protection,
            summary: `${planned.scratchpadName} on ${planned.label}`,
          },
          origin,
          signal,
        );
      const run: Run = {
        id: `run_${randomUUID()}`,
        origin,
        abort: new AbortController(),
        process: null,
        stopped: null,
        silent: false,
        done: false,
      };
      runs.set(run.id, run);
      setImmediate(() => {
        execute(run, params, planned).catch((error: unknown) => {
          services.logger.error('A code run failed', {
            runId: run.id,
            error: error instanceof Error ? error.name : typeof error,
          });
        });
      });
      return { runId: run.id };
    },

    async cancel(runId, origin) {
      const run = runs.get(runId);
      if (!run || run.done || run.origin.id !== origin.id)
        throw suiteError('NOT_FOUND', `No running code run ${runId}`);
      await stop(run, 'cancelled');
    },

    releaseOrigin(origin) {
      for (const run of runs.values())
        if (run.origin.id === origin.id) {
          run.silent = true;
          void stop(run, 'cancelled');
        }
    },

    closeAll() {
      for (const run of runs.values()) {
        run.silent = true;
        void stop(run, 'cancelled');
      }
    },
  };
}

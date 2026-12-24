import { randomBytes, randomUUID } from 'node:crypto';
import { finished } from 'node:stream/promises';

import {
  CODE_FAILURE_STATUSES,
  runLevel,
  suiteError,
  type CodeLintFinding,
  type CodeRecordedLevel,
  type CodeRunEvent,
  type CodeRunOutcome,
  type CodeStatusCode,
  type CodeWrite,
} from '@suite/contracts';

import type { Protection } from '#core/runtime/protection';
import type { CoreServices, OriginPort } from '#core/services';
import type { Runner, RunnerProcess, ResolvedTarget } from './runners/types';
import { RunnerStartError, within } from './runners/types';
import { applyDryRun } from './apply';
import { approvalSummary, dryRunPreview, riskClassFor } from './approval';
import { loaderOptionsFor, type LevelOptions } from './levels';
import { lint } from './lint';
import {
  createRunRecords,
  scratchpadRef,
  type RunRecord,
  type RunRecordStore,
  type RunRecords,
} from './records';
import { buildScript, CODE_RUN_LIMITS, newMarker } from './script';
import { createStreamParser } from './stream';
import { planRun, targetIdentity, type CodeRunParams, type RunPlan } from './targets';

// code.run, code.apply and code.cancel (run-code design §3.1, §10; query-lens design §5). Like query.run, the handler
// validates, asks the safety ladder (suite principles §4.4; the level picks the risk class, and a danger finding of the
// lint makes it destructive in a protected environment) and answers with the run id; the process starts after the
// response, so no event can reach a window before it knows the id. Every run ends with exactly one code.run.finished,
// its last event. Each run gets a record (records.ts), and a Dry run with writes registers the preview its Apply needs.
// Logs carry run ids, levels, target kinds and outcomes, never code or output.

export interface CodeRuns {
  start(params: CodeRunParams, origin: OriginPort, signal: AbortSignal): Promise<{ runId: string }>;
  /** code.apply: reruns a finished Dry run as an Apply (apply.ts). */
  apply(runId: string, origin: OriginPort, signal: AbortSignal): Promise<{ runId: string }>;
  /** NOT_FOUND for an unknown or finished run, or another window's. */
  cancel(runId: string, origin: OriginPort): Promise<void>;
  /** Kills that window's runs; sends nothing more to it. */
  releaseOrigin(origin: OriginPort): void;
  closeAll(): void;
  records: RunRecords;
}

/** A planned run, ready to approve and start: code.run's, or an Apply's. */
export interface LaunchRequest {
  params: CodeRunParams;
  planned: RunPlan;
  level: CodeRecordedLevel;
  /** For an Apply: the dry run it applies. */
  dryRun?: { runId: string; writes: CodeWrite[]; previewHash: string | null };
}

export type Runners = { [K in ResolvedTarget['kind']]: Runner<Extract<ResolvedTarget, { kind: K }>> };

export interface CodeRunsDeps {
  services: CoreServices;
  protection: Pick<Protection, 'requireApproval' | 'registerPreview' | 'effective'>;
  runners: Runners;
  /** Test seams. */
  plan?: typeof planRun;
  records?: RunRecordStore;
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
/** PHP's own exit on a fatal error, which its stderr explains. */
const PHP_FATAL_EXIT = 255;

/**
 * Why a run that ended before the loader started failed, when its exit tells: 127 from a server's shell or a container
 * is a missing php. Through Lerd's wrapper (B9) any other exit but PHP's own is the wrapper's: outside the home folder
 * its container can't reach the folder; inside it, Lerd couldn't start PHP.
 */
export function failureBeforeStart(
  target: ResolvedTarget,
  exitCode: number | null,
): { status: CodeStatusCode; detail?: string } | null {
  if (target.kind !== 'local') return exitCode === NOT_FOUND_EXIT ? { status: 'phpNotFound' } : null;
  if (!target.lerd || exitCode === null || exitCode === 0 || exitCode === PHP_FATAL_EXIT) return null;
  return target.lerd.shared ? { status: 'phpNotFound' } : { status: 'folderUnreachable', detail: target.cwd };
}

interface Run {
  id: string;
  record: RunRecord;
  /** The lint's findings for a run in a Project environment. */
  findings: CodeLintFinding[];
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
  const records = deps.records ?? createRunRecords({ logger: services.logger });
  const runs = new Map<string, Run>();

  const stop = (run: Run, why: 'cancelled' | 'timeout' | null): Promise<void> => {
    if (run.stopped === null && why !== null) run.stopped = why;
    run.abort.abort();
    return run.process?.kill() ?? Promise.resolve();
  };

  /** Registers a finished Dry run's preview, if it has one (approval.ts). The hash, or null. */
  function registerPreview(run: Run): string | null {
    const preview = dryRunPreview(run.record, run.findings);
    if (preview === null) return null;
    try {
      deps.protection.registerPreview(preview);
    } catch (error) {
      services.logger.warn('A code dry run could not register its preview', {
        runId: run.id,
        error: error instanceof Error ? error.name : typeof error,
      });
      return null;
    }
    return preview.payloadHash;
  }

  /** Runs one planned run to its finished event. Never throws. */
  async function execute(run: Run, planned: RunPlan, levelOptions: LevelOptions): Promise<void> {
    const started = Date.now();
    const { record } = run;
    let php = planned.php;
    let failed = false;
    let exception = false;
    let complete = false;
    let sawStarted = false;
    const send = (event: CodeRunEvent): void => {
      records.event(record, event);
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
        // The loader stopped a Dry run it couldn't roll back before the code ran (levels.ts).
        if (event.code === 'rollbackUnavailable' && !levelOptions.rollbackOptional) failed = true;
        if (event.code === 'complete') complete = true;
        if (event.code === 'rolledBack') record.rolledBack = true;
        if (event.code === 'protectionLost') record.protectionLost = true;
        if (event.code === 'started') {
          sawStarted = true;
          if (event.detail !== undefined) php = { version: event.detail };
        }
      }
      if (event.type === 'exception') exception = true;
      if (event.type === 'writes') record.writes = event.items;
      flush();
      send(event);
    };

    /** Ends the run: `exitCode` is the process's own exit status, null for a run that was stopped or never ran. */
    const finish = (outcome: CodeRunOutcome, exitCode: number | null = null): void => {
      flush();
      run.done = true;
      runs.delete(run.id);
      record.finishedAt = Date.now();
      record.durationMs = record.finishedAt - started;
      record.outcome = outcome;
      record.exitCode = exitCode;
      record.php = php?.version ?? null;
      record.previewHash = registerPreview(run);
      if (!run.silent)
        services.events.toOrigin(run.origin, 'code.run.finished', {
          runId: run.id,
          durationMs: record.durationMs,
          php,
          outcome,
          exitCode,
        });
      services.logger.info('Code run finished', {
        runId: run.id,
        level: record.level,
        target: planned.target.kind,
        outcome,
      });
      records.finished(record);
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
      buildScript(record.params.code, {
        marker,
        root: planned.root,
        ...levelOptions,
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
    const early = sawStarted || failed ? null : failureBeforeStart(target, exited.code);
    if (early) {
      status(early.status, early.detail);
      failed = true;
    }
    finish(failed ? 'failed' : exception ? 'exception' : complete ? 'ok' : 'failed', exited.code);
  }

  /** Asks the safety ladder for a run in a Project environment (a rejection creates no run), then starts it. */
  async function launch(
    request: LaunchRequest,
    origin: OriginPort,
    signal: AbortSignal,
  ): Promise<{ runId: string }> {
    const { params, planned, level, dryRun } = request;
    const context = planned.protection;
    let findings: CodeLintFinding[] = [];
    let protectedEnvironment = false;
    let approvalId: string | null = null;
    if (context) {
      findings = lint(params.code);
      protectedEnvironment = (await deps.protection.effective(context)).protected;
      ({ approvalId } = await deps.protection.requireApproval(
        {
          applet: 'code',
          riskClass: riskClassFor(level, protectedEnvironment, findings),
          target: planned.label,
          context,
          summary: approvalSummary({
            level,
            code: params.code,
            findings,
            ...(dryRun ? { writes: dryRun.writes } : {}),
          }),
          ...(dryRun?.previewHash ? { previewHash: dryRun.previewHash } : {}),
        },
        origin,
        signal,
      ));
    }
    const id = `run_${randomUUID()}`;
    const run: Run = {
      id,
      record: {
        runId: id,
        params,
        level,
        applyOf: dryRun?.runId ?? null,
        scratchpad: scratchpadRef(params),
        scratchpadName: planned.scratchpadName,
        context,
        protectedEnvironment,
        target: { label: planned.label, identity: targetIdentity(planned) },
        approvalId,
        lintRules: [...new Set(findings.map((finding) => finding.rule))],
        startedAt: Date.now(),
        finishedAt: null,
        durationMs: null,
        outcome: null,
        php: null,
        writes: null,
        rolledBack: false,
        protectionLost: false,
        previewHash: null,
        applied: false,
      },
      findings,
      origin,
      abort: new AbortController(),
      process: null,
      stopped: null,
      silent: false,
      done: false,
    };
    runs.set(run.id, run);
    records.started(run.record);
    const levelOptions = loaderOptionsFor(
      level,
      dryRun?.writes ?? null,
      params.level === undefined && !context,
    );
    setImmediate(() => {
      execute(run, planned, levelOptions).catch((error: unknown) => {
        services.logger.error('A code run failed', {
          runId: run.id,
          error: error instanceof Error ? error.name : typeof error,
        });
      });
    });
    return { runId: run.id };
  }

  return {
    records,

    async start(params, origin, signal) {
      const planned = await plan(params, { services, windowId: origin.windowId, signal });
      return launch({ params, planned, level: runLevel(params) }, origin, signal);
    },

    apply(runId, origin, signal) {
      return applyDryRun(
        { records, plan: (params) => plan(params, { services, windowId: origin.windowId, signal }), launch },
        runId,
        origin,
        signal,
      );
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

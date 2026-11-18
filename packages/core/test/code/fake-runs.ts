import { PassThrough } from 'node:stream';

import { CORE_EVENTS, type CodeRunEvent, type CodeStatusCode } from '@suite/contracts';
import { expect, vi } from 'vitest';

import { createCodeRuns, type CodeRunsDeps, type Runners } from '#core/applets/code/runs';
import type { Runner, RunnerProcess } from '#core/applets/code/runners/types';
import type { RunPlan } from '#core/applets/code/targets';
import { silentLogger } from '#core/server/logger';
import type { CoreServices, OriginPort } from '#core/services';
import { createMemoryStore } from '#core/store/memory';

// The run manager with fake runners, for runs.test.ts and apply.test.ts: fake php processes that emit framed events.

export const W1 = { id: 1 } as unknown as OriginPort;
export const W2 = { id: 2 } as unknown as OriginPort;

export interface FakeProcess extends RunnerProcess {
  script: Promise<string>;
  /** Writes a framed event with the run's marker. */
  emit(event: CodeRunEvent | Record<string, unknown>): Promise<void>;
  out(text: string, stream?: 'stdout' | 'stderr'): void;
  exit(code: number | null, signal?: string | null): void;
  killed: boolean;
}

export function fakeProcess(): FakeProcess {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let resolveExit: (value: { code: number | null; signal: string | null }) => void = () => undefined;
  const exited = new Promise<{ code: number | null; signal: string | null }>(
    (resolve) => (resolveExit = resolve),
  );
  const script = new Promise<string>((resolve) => {
    let text = '';
    stdin.on('data', (chunk: Buffer) => (text += chunk.toString()));
    stdin.on('end', () => resolve(text));
  });
  const marker = script.then((text) => {
    const options = [...text.matchAll(/base64_decode\('([^']*)'\)/g)][2]?.[1] ?? '';
    return (JSON.parse(Buffer.from(options, 'base64').toString()) as { marker: string }).marker;
  });
  const process: FakeProcess = {
    stdin,
    stdout,
    stderr,
    exited,
    script,
    killed: false,
    async emit(event) {
      stdout.write(`\x1e${await marker}\x1f${JSON.stringify(event)}\n`);
    },
    out(text, stream = 'stdout') {
      (stream === 'stdout' ? stdout : stderr).write(text);
    },
    exit(code, signal = null) {
      stdout.end();
      stderr.end();
      resolveExit({ code, signal });
    },
    kill: vi.fn(() => {
      process.killed = true;
      process.exit(null, 'SIGKILL');
      return Promise.resolve();
    }),
  };
  return process;
}

export const localPlan = (extra: Partial<RunPlan> = {}): RunPlan => ({
  target: { kind: 'local', binary: 'php', cwd: '/tmp' },
  root: null,
  protection: null,
  label: 'local',
  scratchpadName: 'scratchpad',
  php: { version: '8.3.0' },
  ...extra,
});

export function setup(
  opts: {
    plan?: RunPlan;
    start?: Runner['start'];
    approve?: () => Promise<{ approvalId: string }>;
    protection?: CodeRunsDeps['protection'];
  } = {},
) {
  const store = createMemoryStore();
  const sent: Array<{ origin: OriginPort; event: string; payload: unknown }> = [];
  const services = {
    store,
    logger: silentLogger,
    events: {
      broadcast: vi.fn(),
      toOrigin: (origin: OriginPort, event: string, payload: unknown) =>
        sent.push({ origin, event, payload }),
    },
  } as unknown as CoreServices;
  const processes: FakeProcess[] = [];
  const start = vi.fn(
    opts.start ??
      (() => {
        const process = fakeProcess();
        processes.push(process);
        return Promise.resolve(process);
      }),
  );
  const runner = { kind: 'local', start } as unknown as Runner;
  const runners = { local: runner, server: runner, docker: runner } as unknown as Runners;
  const approve = vi.fn(opts.approve ?? (() => Promise.resolve({ approvalId: 'apr_1' })));
  const registerPreview = vi.fn(() => ({ previewId: 'prv_1' }));
  const runs = createCodeRuns({
    services,
    protection: opts.protection ?? {
      requireApproval: approve,
      registerPreview,
      effective: () => Promise.resolve({ protected: true }) as never,
    },
    runners,
    plan: () => Promise.resolve(opts.plan ?? localPlan()),
    flushMs: 5,
    graceMs: 0,
  });
  const eventsOf = (runId: string) =>
    sent
      .filter((e) => (e.payload as { runId: string }).runId === runId)
      .map((e) => (e.event === 'code.run.event' ? (e.payload as { event: CodeRunEvent }).event : e.payload));
  /** The run's own events (code.run.event, read as its contract has them), without the other events about it. */
  const runEventsOf = (runId: string): CodeRunEvent[] =>
    sent.flatMap((e) => {
      if (e.event !== 'code.run.event') return [];
      const parsed = CORE_EVENTS['code.run.event'].payload.safeParse(e.payload);
      return parsed.success && parsed.data.runId === runId ? [parsed.data.event] : [];
    });
  const finished = async (runId: string) => {
    await vi.waitFor(() => expect(sent.some((e) => e.event === 'code.run.finished')).toBe(true), {
      timeout: 4000,
    });
    return sent.find(
      (e) => e.event === 'code.run.finished' && (e.payload as { runId: string }).runId === runId,
    )?.payload as { outcome: string; php: unknown; durationMs: number };
  };
  const nextProcess = async () => {
    await vi.waitFor(() => expect(processes.length).toBeGreaterThan(0));
    return processes.shift() as FakeProcess;
  };
  return { store, sent, runs, start, approve, registerPreview, eventsOf, runEventsOf, finished, nextProcess };
}

export const params = { code: 'User::count()', rollback: false };
export const signal = new AbortController().signal;

/** The run options the built script hands the loader. */
export async function scriptOptions(process: FakeProcess): Promise<Record<string, unknown>> {
  const script = await process.script;
  return JSON.parse(
    Buffer.from([...script.matchAll(/base64_decode\('([^']*)'\)/g)][2]?.[1] ?? '', 'base64').toString(),
  ) as Record<string, unknown>;
}

export const PROJECT_PLAN = (
  context: { projectId: string; environmentKey: string },
  extra: Partial<RunPlan> = {},
) => localPlan({ protection: context, label: `shop · ${context.environmentKey} (local /tmp)`, ...extra });

/** Ends a fake run with a writes event, then `statuses`, then complete. */
export async function endWith(
  process: FakeProcess,
  items: unknown[] = [],
  statuses: CodeStatusCode[] = [],
): Promise<void> {
  await process.emit({ type: 'status', code: 'started', detail: '8.3.0' });
  await process.emit({ type: 'writes', items });
  for (const code of statuses) await process.emit({ type: 'status', code });
  await process.emit({ type: 'status', code: 'complete' });
  process.exit(0);
}

export const DELETE_ONE = {
  connection: 'sqlite',
  operation: 'delete',
  table: 'users',
  statements: 1,
  rows: 1,
};

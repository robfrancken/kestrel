import { suiteError, type ReleaseGateRequest, type ReleaseGateResult } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CoreServices, Logger } from '#core/services';
import { collectReleaseGates, loadReleaseGateModules } from '../index';
import {
  createReleaseGates,
  defineReleaseGate,
  RELEASE_GATE_TIMEOUT_MS,
  type ReleaseGateProvider,
} from '../registry';

// Review Phase 2 plan §3.7: the release-gate registry. Every provider runs in parallel with a 10 s budget; a timeout,
// a throw or a malformed answer reads `unknown`, never `approved`, and the registry itself never throws.

const req: ReleaseGateRequest = {
  projectId: 'p1',
  environmentKey: 'production',
  ref: { sha: 'a'.repeat(40) },
};

function services(): CoreServices & { logged: { message: string; fields?: Record<string, unknown> }[] } {
  const logged: { message: string; fields?: Record<string, unknown> }[] = [];
  const log = (message: string, fields?: Record<string, unknown>) => logged.push({ message, fields });
  const logger: Logger = { error: log, warn: log, info: log, debug: log };
  return { logger, logged } as unknown as CoreServices & { logged: typeof logged };
}

const result = (gate: string, patch: Partial<ReleaseGateResult> = {}): ReleaseGateResult => ({
  gate,
  mode: 'required',
  state: 'approved',
  summary: `${gate}: approved`,
  link: null,
  data: {},
  ...patch,
});

/** A provider whose mode is `required` and whose check answers `answer`. */
const provider = (
  id: string,
  answer: ReleaseGateProvider['check'] = () => Promise.resolve(result(id)),
  mode: ReleaseGateProvider['mode'] = () => 'required',
): ReleaseGateProvider => defineReleaseGate({ id, mode, check: answer });

const unknown = (gate: string, mode: 'advisory' | 'required', summary: string) => ({
  gate,
  mode,
  state: 'unknown',
  summary,
  link: null,
  data: {},
});

afterEach(() => vi.useRealTimers());

describe('discovery', () => {
  it("finds review's provider by its file, and nothing else", () => {
    const found = collectReleaseGates(loadReleaseGateModules());
    expect(found.map((p) => p.id)).toEqual(['review']);
  });

  it('refuses a file without a provider, and two providers with one id', () => {
    expect(() => collectReleaseGates({ '../applets/x/release-gate.ts': {} })).toThrow(/no release gate/);
    expect(() =>
      collectReleaseGates({
        '../applets/x/release-gate.ts': { default: provider('qa') },
        '../applets/y/release-gate.ts': { default: provider('qa') },
      }),
    ).toThrow(/twice/);
  });
});

describe('check', () => {
  it('answers nothing without a provider, and skips one that is off for the environment', async () => {
    expect(await createReleaseGates([], services()).check(req, new AbortController().signal)).toEqual([]);
    const off = provider(
      'review',
      () => Promise.reject(new Error('never asked')),
      () => null,
    );
    expect(await createReleaseGates([off], services()).check(req, new AbortController().signal)).toEqual([]);
  });

  it('runs every provider in parallel and sorts the results by gate', async () => {
    const started: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const slow = (id: string) =>
      provider(id, async () => {
        started.push(id);
        await gate;
        return result(id);
      });
    const answer = createReleaseGates([slow('zeta'), slow('alpha')], services()).check(
      req,
      new AbortController().signal,
    );
    await vi.waitFor(() => expect(started).toHaveLength(2));
    release();
    expect((await answer).map((r) => r.gate)).toEqual(['alpha', 'zeta']);
  });

  it('passes the mode, the services and a signal to the check', async () => {
    const core = services();
    const check = vi.fn<ReleaseGateProvider['check']>(() =>
      Promise.resolve(result('qa', { mode: 'advisory' })),
    );
    const [answer] = await createReleaseGates([provider('qa', check, () => 'advisory')], core).check(
      req,
      new AbortController().signal,
    );
    expect(answer).toMatchObject({ gate: 'qa', mode: 'advisory', state: 'approved' });
    expect(check).toHaveBeenCalledWith(req, {
      services: core,
      mode: 'advisory',
      signal: expect.any(AbortSignal) as AbortSignal,
    });
  });

  it('answers unknown with the mode after 10 s, and aborts the check', async () => {
    vi.useFakeTimers();
    let seen: AbortSignal | null = null;
    const hangs = provider(
      'review',
      (_req, { signal }) => {
        seen = signal;
        return new Promise<ReleaseGateResult>(() => undefined);
      },
      () => 'advisory',
    );
    const answer = createReleaseGates([hangs], services()).check(req, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(RELEASE_GATE_TIMEOUT_MS);
    expect(await answer).toEqual([unknown('review', 'advisory', 'review: no answer in 10 s')]);
    expect(seen!.aborted).toBe(true);
  });

  it('answers unknown when the caller cancels, even if the check never looks at its signal', async () => {
    const controller = new AbortController();
    const answer = createReleaseGates(
      [provider('review', () => new Promise<ReleaseGateResult>(() => undefined))],
      services(),
    ).check(req, controller.signal);
    controller.abort();
    expect(await answer).toEqual([unknown('review', 'required', 'review: the check was cancelled')]);
  });

  it('answers unknown for a throw, logged by its code only', async () => {
    const core = services();
    const throws = provider('review', () =>
      Promise.reject(suiteError('RATE_LIMITED', 'token ghp_secret was refused')),
    );
    const syncThrow = provider('qa', () => {
      throw new Error('boom');
    });
    expect(
      await createReleaseGates([throws, syncThrow], core).check(req, new AbortController().signal),
    ).toEqual([
      unknown('qa', 'required', 'qa: could not be checked (INTERNAL)'),
      unknown('review', 'required', 'review: could not be checked (RATE_LIMITED)'),
    ]);
    expect(JSON.stringify(core.logged)).not.toContain('ghp_secret');
    expect(core.logged).toContainEqual({
      message: 'A release gate failed',
      fields: { gate: 'review', code: 'RATE_LIMITED' },
    });
  });

  it('answers unknown for a result that fails the schema, names another gate, or changes the mode', async () => {
    const answers: Record<string, ReleaseGateResult> = {
      long: result('long', { summary: 'x'.repeat(501) }),
      lines: result('lines', { summary: 'two\nlines' }),
      secret: result('secret', { data: { token: 'ghp_x' } }),
      other: result('somebody-else'),
      lowered: result('lowered', { mode: 'advisory' }),
    };
    const providers = Object.keys(answers).map((id) => provider(id, () => Promise.resolve(answers[id]!)));
    const found = await createReleaseGates(providers, services()).check(req, new AbortController().signal);
    expect(found).toEqual(
      ['lines', 'long', 'lowered', 'other', 'secret'].map((id) =>
        unknown(id, 'required', `${id}: answered malformed`),
      ),
    );
  });

  it('counts a provider whose mode throws as required, so an unreadable gate never lowers the rung', async () => {
    const check = vi.fn<ReleaseGateProvider['check']>();
    const broken = provider('review', check, () => {
      throw suiteError('NOT_FOUND', 'Project p1 not found');
    });
    expect(await createReleaseGates([broken], services()).check(req, new AbortController().signal)).toEqual([
      unknown('review', 'required', "review: couldn't tell whether it applies (NOT_FOUND)"),
    ]);
    expect(check).not.toHaveBeenCalled();
  });

  it('keeps a valid answer as it is', async () => {
    const answer = result('review', {
      state: 'stale',
      summary: 'QA: #128 has new commits since @ana’s approval',
      link: 'suite://review/approvalFor?p=e30',
      data: { repository: 'acme/shop', pull: 128 },
    });
    expect(
      await createReleaseGates([provider('review', () => Promise.resolve(answer))], services()).check(
        req,
        new AbortController().signal,
      ),
    ).toEqual([answer]);
  });
});

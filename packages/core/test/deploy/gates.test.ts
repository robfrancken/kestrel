import type { DeployRungInfo, ReleaseGateResult } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import {
  gateLines,
  gateRequest,
  gatedRung,
  liveCommit,
  NO_COMMIT,
  timelineGates,
  unmetGates,
  wasLive,
} from '#core/applets/deploy/gates';

// Deploy design §3.6 and the deploy Phase 2 plan §3.10 (WP 15.8): what deploy makes of the release gates' results.
// A gate only ever raises the rung; a `required` gate that isn't approved, unknown included, asks at `typed` with a
// reason; an advisory one only informs.

const result = (patch: Partial<ReleaseGateResult> = {}): ReleaseGateResult => ({
  gate: 'review',
  mode: 'required',
  state: 'approved',
  summary: 'QA: approved by @ana on eeeeeee (#128, base main), 2 h ago',
  link: null,
  data: {},
  ...patch,
});

const rung = (patch: Partial<DeployRungInfo> = {}): DeployRungInfo => ({
  rung: 'confirm',
  source: 'default',
  team: null,
  ...patch,
});

const team = { projectName: 'shop', environmentKey: 'production' };

describe('unmetGates', () => {
  it('counts every state but approved of a required gate, unknown included, and never an advisory one', () => {
    for (const state of ['changesRequested', 'pending', 'stale', 'none', 'unknown'] as const) {
      expect(unmetGates([result({ state })])).toHaveLength(1);
      expect(unmetGates([result({ state, mode: 'advisory' })])).toEqual([]);
    }
    expect(unmetGates([result()])).toEqual([]);
  });

  it("counts a mode it doesn't know as required: only advisory is ever let through (fail-safe)", () => {
    expect(unmetGates([result({ mode: 'strict' as never, state: 'pending' })])).toHaveLength(1);
  });

  it('counts no commit to check as an unmet required gate', () => {
    expect(unmetGates([NO_COMMIT])).toEqual([NO_COMMIT]);
    expect(NO_COMMIT).toMatchObject({ mode: 'required', state: 'unknown' });
  });
});

describe('gatedRung', () => {
  it('raises a looser rung to typed, naming the gate as its source', () => {
    for (const own of ['allow', 'preview', 'confirm'] as const)
      expect(gatedRung(rung({ rung: own }), [result({ state: 'unknown' })])).toEqual({
        rung: 'typed',
        source: 'gate',
        team: null,
      });
  });

  it('never lowers a rung, and keeps the source of one the gate raised nothing on', () => {
    const typed = rung({ rung: 'typed', source: 'team', team });
    expect(gatedRung(typed, [result({ state: 'unknown' })])).toEqual(typed);
    expect(gatedRung(typed, [result()])).toEqual(typed);
    const blocked = rung({ rung: 'block', source: 'personal' });
    expect(gatedRung(blocked, [result({ state: 'stale' })])).toEqual(blocked);
    expect(
      gatedRung(rung(), [result(), result({ gate: 'other', mode: 'advisory', state: 'unknown' })]),
    ).toEqual(rung());
    expect(gatedRung(rung({ rung: 'allow' }), [])).toEqual(rung({ rung: 'allow' }));
  });
});

describe('gateLines', () => {
  it("adds each result's summary to the approval, saying which required gate isn't met", () => {
    expect(
      gateLines([
        result(),
        result({ gate: 'other', mode: 'advisory', state: 'pending', summary: 'Other: waiting' }),
        result({ state: 'unknown', summary: 'QA: not signed in to github.com' }),
      ]),
    ).toEqual([
      'Release gate: QA: approved by @ana on eeeeeee (#128, base main), 2 h ago',
      'Release gate (advisory): Other: waiting',
      'Release gate not met (required): QA: not signed in to github.com',
    ]);
  });
});

describe('timelineGates', () => {
  it('records every result, an unmet required one as overridden with the reason given', () => {
    expect(
      timelineGates(
        [
          result({ state: 'unknown' }),
          result({ gate: 'other', mode: 'advisory', state: 'stale' }),
          result({ gate: 'third' }),
        ],
        'Hotfix for the outage; QA signs off after',
      ),
    ).toEqual([
      {
        gate: 'review',
        mode: 'required',
        state: 'unknown',
        overridden: true,
        reason: 'Hotfix for the outage; QA signs off after',
      },
      { gate: 'other', mode: 'advisory', state: 'stale', overridden: false, reason: null },
      { gate: 'third', mode: 'required', state: 'approved', overridden: false, reason: null },
    ]);
  });
});

describe('gateRequest', () => {
  const sha = 'a'.repeat(40);
  const releases = {
    projectId: 'p1',
    environmentKey: 'staging',
    kind: 'deploy' as const,
    strategy: 'releases' as const,
  };
  const script = { ...releases, strategy: 'script' as const };
  const ask = (ref: object) => ({ projectId: 'p1', environmentKey: 'staging', ref });

  it('asks about the one SHA a releases deploy ships, and never a branch head without one', () => {
    expect(gateRequest({ ...releases, sha, ref: 'develop' }, false)).toEqual(ask({ sha }));
    expect(gateRequest({ ...releases, sha: null, ref: 'develop' }, false)).toBe('noCommit');
  });

  it("sends a script deploy's ref as what it is: a SHA as a SHA, else as the branch", () => {
    expect(gateRequest({ ...script, sha: null, ref: sha }, false)).toEqual(ask({ sha }));
    expect(gateRequest({ ...script, sha: null, ref: 'develop' }, false)).toEqual(ask({ branch: 'develop' }));
    expect(gateRequest({ ...script, sha, ref: 'develop' }, false)).toEqual(ask({ sha }));
    expect(gateRequest({ ...script, sha: null, ref: null }, false)).toBe('noCommit');
  });

  it('exempts a rollback to a release that was live before, and gates one that never was, by its SHA', () => {
    const rollback = { ...releases, kind: 'rollback' as const, ref: '20261024-1' };
    expect(gateRequest({ ...rollback, sha }, true)).toBeNull();
    expect(gateRequest({ ...rollback, sha }, false)).toEqual(ask({ sha }));
    expect(gateRequest({ ...rollback, sha: null }, false)).toBe('noCommit');
  });

  it('tells the gates what is live on a deploy, or that it can’t say, and never on a rollback (review Phase 3 plan §3.4)', () => {
    const live = 'b'.repeat(40);
    expect(gateRequest({ ...releases, sha, ref: 'main' }, false, live)).toEqual({
      ...ask({ sha }),
      since: { sha: live },
    });
    expect(gateRequest({ ...script, sha: null, ref: 'main' }, false, null)).toEqual({
      ...ask({ branch: 'main' }),
      since: null,
    });
    const rollback = { ...releases, kind: 'rollback' as const, ref: '20261024-1' };
    expect(gateRequest({ ...rollback, sha }, false, live)).toEqual(ask({ sha }));
  });
});

describe('liveCommit (review Phase 3 plan §3.4, Q18)', () => {
  const live = 'c'.repeat(40);
  const older = 'd'.repeat(40);
  const entry = (
    sha: string | null,
    finishedAt: string,
    outcome: 'succeeded' | 'failed' = 'succeeded',
    kind: 'deploy' | 'rollback' = 'deploy',
  ) => ({
    deployId: `dep_${finishedAt}`,
    kind,
    releaseId: null,
    sha,
    branch: 'main',
    by: 'ana',
    startedAt: finishedAt,
    finishedAt,
    outcome,
  });
  const history = [
    entry(older, '2026-10-20T08:00:00.000Z'),
    entry(live, '2026-10-24T08:00:00.000Z'),
    entry('e'.repeat(40), '2026-10-25T08:00:00.000Z', 'failed'),
  ];

  it('is the newest succeeded deploy or rollback’s SHA, when every Server agrees', () => {
    expect(liveCommit([history])).toBe(live);
    expect(liveCommit([history, [...history].reverse()])).toBe(live);
    expect(
      liveCommit([[...history, entry(older, '2026-10-26T08:00:00.000Z', 'succeeded', 'rollback')]]),
    ).toBe(older);
  });

  it('is null with no Server, no history, Servers that disagree, or a newest one without a full SHA', () => {
    expect(liveCommit([])).toBeNull();
    expect(liveCommit([[]])).toBeNull();
    expect(liveCommit([history, [entry(older, '2026-10-24T08:00:00.000Z')]])).toBeNull();
    expect(liveCommit([[...history, entry(null, '2026-10-26T08:00:00.000Z')]])).toBeNull();
    expect(liveCommit([[...history, entry('abc1234', '2026-10-26T08:00:00.000Z')]])).toBeNull();
  });

  it('sends a SHA only in full and lowercase', () => {
    expect(liveCommit([[entry(live.toUpperCase(), '2026-10-24T08:00:00.000Z')]])).toBe(live);
    expect(liveCommit([[entry(`${live} `, '2026-10-24T08:00:00.000Z')]])).toBeNull();
  });
});

describe('gateLines for a range', () => {
  it('says a range that couldn’t be traced may start at a hotfix deployed from another branch', () => {
    const [line] = gateLines([result({ state: 'unknown', data: { reason: 'rangeTooLarge' } })]);
    expect(line).toMatch(/hotfix deployed from another branch/);
    expect(gateLines([result()])[0]).not.toMatch(/hotfix/);
  });
});

describe('wasLive', () => {
  const entry = (releaseId: string, outcome: 'succeeded' | 'failed' | 'cancelled') => ({
    deployId: `dep_${releaseId}_${outcome}`,
    kind: 'deploy' as const,
    releaseId,
    sha: null,
    branch: null,
    by: 'ana',
    startedAt: '2026-10-24T08:00:00.000Z',
    finishedAt: '2026-10-24T08:01:00.000Z',
    outcome,
  });

  it('says a release was live only when a run that made it live succeeded', () => {
    expect(wasLive([entry('r1', 'succeeded')], 'r1')).toBe(true);
    expect(wasLive([entry('r1', 'failed'), entry('r1', 'cancelled'), entry('r2', 'succeeded')], 'r1')).toBe(
      false,
    );
    expect(wasLive([], 'r1')).toBe(false);
  });
});

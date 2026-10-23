import type { DeployRungInfo, ReleaseGateResult } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { gateLines, gateRequest, gatedRung, timelineGates, unmetGates } from '#core/applets/deploy/gates';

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
  const run = { projectId: 'p1', environmentKey: 'staging', kind: 'deploy' as const };

  it('asks about the one SHA a deploy ships, else its branch, and nothing for a rollback', () => {
    const sha = 'a'.repeat(40);
    expect(gateRequest({ ...run, sha, ref: 'develop' })).toEqual({
      projectId: 'p1',
      environmentKey: 'staging',
      ref: { sha },
    });
    expect(gateRequest({ ...run, sha: null, ref: 'develop' })).toEqual({
      projectId: 'p1',
      environmentKey: 'staging',
      ref: { branch: 'develop' },
    });
    expect(gateRequest({ ...run, kind: 'rollback', sha, ref: null })).toBeNull();
  });
});

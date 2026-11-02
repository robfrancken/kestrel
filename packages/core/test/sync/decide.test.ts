import { describe, expect, it } from 'vitest';

import { decide, type Base, type Side } from '#core/sync/decide';

// WP 5.20 plan §3.5 and briefs/sync-plan.md change 7: per entity, the base both sides last agreed on, this computer's
// version and the folder's decide what a run does. Every row of the plan's table, the late cloud overwrite, and the
// clock rules.

const NOW = new Date('2026-11-03T12:00:00.000Z');
const at = (minutes: number): string => new Date(NOW.getTime() + minutes * 60_000).toISOString();
const base = (hash: string, modifiedAt = at(-60), ours = false): Base => ({ hash, modifiedAt, ours });
const side = (hash: string, modifiedAt: string, machine = 'm-local'): Side => ({ hash, modifiedAt, machine });
const remote = (hash: string, modifiedAt: string, machine = 'm-remote'): Side =>
  side(hash, modifiedAt, machine);
const run = (b: Base | null, local: Side | null, folder: Side | null) => decide(b, local, folder, NOW);

describe('decide, with a base', () => {
  it('same and same: nothing', () => {
    expect(run(base('a'), side('a', at(-60)), remote('a', at(-60)))).toEqual({ action: 'none' });
  });

  it('changed here, same there: export', () => {
    expect(run(base('a'), side('b', at(-5)), remote('a', at(-60)))).toEqual({ action: 'export' });
  });

  it('deleted here, same there: export (the file goes)', () => {
    expect(run(base('a'), null, remote('a', at(-60)))).toEqual({ action: 'export' });
  });

  it('same here, changed there: import', () => {
    expect(run(base('a'), side('a', at(-60)), remote('b', at(-5)))).toEqual({ action: 'import' });
  });

  it('same here, deleted there: import (the entity goes)', () => {
    expect(run(base('a'), side('a', at(-60)), null)).toEqual({ action: 'import' });
  });

  it('a late overwrite with an older modifiedAt over our base is a conflict that ours wins', () => {
    // We wrote the base at -10; a cloud client puts back the other computer's version from -30.
    expect(run(base('a', at(-10), true), side('a', at(-10)), remote('b', at(-30)))).toEqual({
      action: 'conflict',
      winner: 'local',
    });
    // Not ours, or newer: an ordinary import.
    expect(run(base('a', at(-10), false), side('a', at(-10)), remote('b', at(-30)))).toEqual({
      action: 'import',
    });
    expect(run(base('a', at(-10), true), side('a', at(-10)), remote('b', at(-5)))).toEqual({
      action: 'import',
    });
  });

  it('changed on both sides to the same: agree', () => {
    expect(run(base('a'), side('b', at(-5)), remote('b', at(-3)))).toEqual({ action: 'agree' });
    expect(run(base('a'), null, null)).toEqual({ action: 'agree' });
  });

  it('changed on both sides differently: the later modifiedAt wins', () => {
    expect(run(base('a'), side('b', at(-5)), remote('c', at(-3)))).toEqual({
      action: 'conflict',
      winner: 'remote',
    });
    expect(run(base('a'), side('b', at(-3)), remote('c', at(-5)))).toEqual({
      action: 'conflict',
      winner: 'local',
    });
  });

  it('deleted here, changed there: the edit wins', () => {
    expect(run(base('a'), null, remote('c', at(-30)))).toEqual({ action: 'conflict', winner: 'remote' });
  });

  it('changed here, deleted there: the edit wins', () => {
    expect(run(base('a'), side('b', at(-30)), null)).toEqual({ action: 'conflict', winner: 'local' });
  });
});

describe('decide, without a base (a computer joining a folder)', () => {
  it('local only exports, remote only imports, both equal agree, both different is decided by time', () => {
    expect(run(null, side('a', at(-5)), null)).toEqual({ action: 'export' });
    expect(run(null, null, remote('a', at(-5)))).toEqual({ action: 'import' });
    expect(run(null, side('a', at(-5)), remote('a', at(-9)))).toEqual({ action: 'agree' });
    expect(run(null, side('a', at(-5)), remote('b', at(-9)))).toEqual({
      action: 'conflict',
      winner: 'local',
    });
    expect(run(null, null, null)).toEqual({ action: 'none' });
  });
});

describe('time', () => {
  it('a remote time 3 hours ahead counts as now', () => {
    // A local edit a minute ago beats a remote one stamped 3 hours ahead, which counts as now... and now is later.
    expect(run(base('a'), side('b', at(-1)), remote('c', at(180)))).toEqual({
      action: 'conflict',
      winner: 'remote',
    });
    // Up to 10 minutes ahead is believed as it is; past that it is now, so a local time 5 minutes ahead wins.
    expect(run(base('a'), side('b', at(5)), remote('c', at(180)))).toEqual({
      action: 'conflict',
      winner: 'local',
    });
  });

  it('year 9999 is clamped', () => {
    expect(run(base('a'), side('b', at(5)), remote('c', '9999-12-31T23:59:59.000Z'))).toEqual({
      action: 'conflict',
      winner: 'local',
    });
    // Not a time at all: the oldest possible, never a winner by time.
    expect(run(base('a'), side('b', at(-60)), remote('c', 'not a date'))).toEqual({
      action: 'conflict',
      winner: 'local',
    });
  });

  it('a tie goes to the larger machine id', () => {
    expect(run(base('a'), side('b', at(-5), 'm-a'), remote('c', at(-5), 'm-b'))).toEqual({
      action: 'conflict',
      winner: 'remote',
    });
    expect(run(base('a'), side('b', at(-5), 'm-b'), remote('c', at(-5), 'm-a'))).toEqual({
      action: 'conflict',
      winner: 'local',
    });
  });
});

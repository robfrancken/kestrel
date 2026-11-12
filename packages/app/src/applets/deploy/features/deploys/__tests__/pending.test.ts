import type { DeployPending, DeployPendingCommit } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { commitsBehind, destructiveMigrations, pendingNote } from '../composables/pending';

// UI-8 follow-up (board OrbEnv): what "Waiting to go out from <branch>" says, as plain functions of deploy.pending.

const commit = (migrations: DeployPendingCommit['migrations']): DeployPendingCommit => ({
  sha: 'a'.repeat(40),
  subject: 'Drop the legacy sessions table',
  author: 'bob',
  at: '2026-11-13T00:00:00.000Z',
  migrations,
});

const pending = (over: Partial<DeployPending>): DeployPending => ({
  branch: 'develop',
  status: 'listed',
  live: { releaseId: '20261113-000000-bbbbbbb', sha: 'b'.repeat(40) },
  commits: [commit([])],
  moreCommits: 0,
  ...over,
});

describe('the quiet line', () => {
  it('says nothing over a list of commits', () => {
    expect(pendingNote(pending({}))).toBeNull();
  });

  it('says everything is live when nothing waits', () => {
    expect(pendingNote(pending({ commits: [] }))).toBe('deploy.pending.nothing');
  });

  it('says this machine has no such branch', () => {
    expect(pendingNote(pending({ status: 'noBranch', commits: [] }))).toBe('deploy.pending.noBranch');
  });

  it('says the branch lacks the live commit, or that the live release names none', () => {
    expect(pendingNote(pending({ status: 'liveUnknown', commits: [] }))).toBe('deploy.pending.notPulled');
    const live = { releaseId: '20261113-000000-bbbbbbb', sha: null };
    expect(pendingNote(pending({ status: 'liveUnknown', live, commits: [] }))).toBe(
      'deploy.pending.noLiveCommit',
    );
  });
});

describe('a commit’s destructive migrations', () => {
  it('names the one that can delete data, or counts them', () => {
    expect(destructiveMigrations(commit([{ name: 'add_x', destructive: false }]))).toBeNull();
    expect(
      destructiveMigrations(
        commit([
          { name: 'add_x', destructive: false },
          { name: 'drop_y', destructive: true },
        ]),
      ),
    ).toEqual({ name: 'drop_y', n: 1 });
    expect(
      destructiveMigrations(
        commit([
          { name: 'drop_y', destructive: true },
          { name: 'drop_z', destructive: true },
        ]),
      ),
    ).toEqual({ name: 'drop_y', n: 2 });
  });
});

describe('how far behind (Home’s row)', () => {
  it('counts the listed commits and the ones past the list', () => {
    expect(commitsBehind(pending({}))).toBe(1);
    expect(commitsBehind(pending({ moreCommits: 4 }))).toBe(5);
    expect(commitsBehind(pending({ commits: [] }))).toBe(0);
  });

  it('can’t say without a list, or with nothing live', () => {
    expect(commitsBehind(pending({ status: 'noBranch', commits: [] }))).toBeNull();
    expect(commitsBehind(pending({ status: 'liveUnknown', commits: [] }))).toBeNull();
    expect(commitsBehind(pending({ live: null }))).toBeNull();
  });
});

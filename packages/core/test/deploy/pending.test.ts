import { DEPLOY_PENDING_MIGRATIONS_MAX, suiteError } from '@suite/contracts';
import { describe, expect, it, vi } from 'vitest';

import { destructiveMigration, LARAVEL_MIGRATIONS, pendingCommits } from '#core/applets/deploy/pending';
import type { UnreleasedCommits } from '#core/applets/deploy/upload';

// deploy.pending (UI-8): the commits waiting on an environment's branch, each with the migrations it adds, flagged
// destructive by a static read of their `up()`; and what it says when this machine can't tell.

const migration = (up: string, down = "Schema::dropIfExists('orders');") =>
  `<?php\nreturn new class extends Migration {\n  public function up(): void {\n    ${up}\n  }\n\n  public function down(): void {\n    ${down}\n  }\n};\n`;

describe('a migration’s up()', () => {
  it.each([
    "Schema::drop('legacy_sessions');",
    "Schema::dropIfExists('legacy_sessions');",
    "Schema::rename('orders', 'purchases');",
    "Schema::table('orders', function (Blueprint $table) { $table->dropColumn('notes'); });",
    "Schema::table('orders', function (Blueprint $table) { $table->renameColumn('notes', 'memo'); });",
    "Schema::table('orders', function (Blueprint $table) { $table->string('notes', 50)->change(); });",
    "Schema::table('orders', fn (Blueprint $table) => $table->dropTimestamps());",
    "DB::statement('DROP TABLE legacy_sessions');",
    "DB::statement('truncate table carts');",
    "DB::table('carts')->delete();",
  ])('is destructive when it runs %s', (up) => {
    expect(destructiveMigration(migration(up))).toBe(true);
  });

  it.each([
    "Schema::create('orders', function (Blueprint $table) { $table->id(); });",
    "Schema::table('orders', function (Blueprint $table) { $table->timestamp('shipped_at')->nullable(); });",
    "Schema::table('orders', function (Blueprint $table) { $table->dropIndex('orders_notes_index'); });",
    "Schema::table('orders', function (Blueprint $table) { $table->dropForeign(['user_id']); });",
    "// Schema::drop('orders') was the old way\n    Schema::create('carts', fn ($t) => $t->id());",
    "/* $table->dropColumn('notes'); */ Schema::create('carts', fn ($t) => $t->id());",
  ])('is not destructive when it runs %s, whatever down() does', (up) => {
    expect(destructiveMigration(migration(up))).toBe(false);
  });
});

const HEAD = 'c'.repeat(40);
const LIVE = { releaseId: '20261113-090000-aaaaaaa', sha: 'a'.repeat(40) };
const commit = (sha: string, added: UnreleasedCommits['commits'][number]['added']) => ({
  sha,
  subject: `Commit ${sha.slice(0, 1)}`,
  author: 'Ada',
  at: '2026-11-13T09:00:00Z',
  added,
});

function source(unreleased: UnreleasedCommits | null) {
  return {
    resolve: vi.fn((ref: string) =>
      ref === 'develop'
        ? Promise.resolve(HEAD)
        : Promise.reject(suiteError('NOT_FOUND', `No branch, tag or commit named ${ref}`)),
    ),
    unreleased: vi.fn(() => Promise.resolve(unreleased)),
  };
}

describe('pendingCommits', () => {
  it('lists the commits since the live release with their migrations, by name, in order', async () => {
    const from = source({
      commits: [
        commit(HEAD, []),
        commit('b'.repeat(40), [
          {
            path: 'database/migrations/2026_10_19_084200_drop_legacy_sessions_table.php',
            text: migration("Schema::drop('legacy_sessions');"),
          },
          {
            path: 'database/migrations/2026_10_14_101500_add_shipped_at_to_orders.php',
            text: migration("Schema::table('orders', fn ($t) => $t->timestamp('shipped_at'));"),
          },
          { path: 'database/migrations/README.md', text: 'Schema::drop' },
        ]),
      ],
      more: 3,
    });
    expect(await pendingCommits(from, 'develop', LIVE, true)).toEqual({
      branch: 'develop',
      status: 'listed',
      live: LIVE,
      commits: [
        { sha: HEAD, subject: 'Commit c', author: 'Ada', at: '2026-11-13T09:00:00Z', migrations: [] },
        {
          sha: 'b'.repeat(40),
          subject: 'Commit b',
          author: 'Ada',
          at: '2026-11-13T09:00:00Z',
          migrations: [
            { name: '2026_10_14_101500_add_shipped_at_to_orders', destructive: false },
            { name: '2026_10_19_084200_drop_legacy_sessions_table', destructive: true },
          ],
        },
      ],
      moreCommits: 3,
    });
    expect(from.unreleased).toHaveBeenCalledWith(HEAD, LIVE.sha, LARAVEL_MIGRATIONS);
  });

  it('reads no migrations for a recipe that runs none, and lists the newest with nothing live', async () => {
    const from = source({ commits: [commit(HEAD, [])], more: 0 });
    expect(await pendingCommits(from, 'develop', null, false)).toMatchObject({
      status: 'listed',
      live: null,
    });
    expect(from.unreleased).toHaveBeenCalledWith(HEAD, null, null);
  });

  it(`lists at most ${DEPLOY_PENDING_MIGRATIONS_MAX} migrations a commit`, async () => {
    const added = Array.from({ length: DEPLOY_PENDING_MIGRATIONS_MAX + 5 }, (_, n) => ({
      path: `database/migrations/${String(n).padStart(3, '0')}_m.php`,
      text: '<?php',
    }));
    const pending = await pendingCommits(
      source({ commits: [commit(HEAD, added)], more: 0 }),
      'develop',
      LIVE,
      true,
    );
    expect(pending.commits[0]?.migrations).toHaveLength(DEPLOY_PENDING_MIGRATIONS_MAX);
    expect(pending.commits[0]?.migrations[0]?.name).toBe('000_m');
  });

  it('says when this machine has no such branch, or not the live commit', async () => {
    const none = { commits: [], moreCommits: 0 };
    expect(await pendingCommits(source(null), 'main', LIVE, true)).toEqual({
      branch: 'main',
      status: 'noBranch',
      live: LIVE,
      ...none,
    });
    expect(await pendingCommits(source(null), 'develop', LIVE, true)).toMatchObject({
      status: 'liveUnknown',
      ...none,
    });
    // A live release that names no commit can't be placed either, and git isn't asked.
    const from = source({ commits: [], more: 0 });
    const live = { ...LIVE, sha: null };
    expect(await pendingCommits(from, 'develop', live, true)).toMatchObject({ status: 'liveUnknown', live });
    expect(from.unreleased).not.toHaveBeenCalled();
  });

  it('passes on any other failure', async () => {
    const from = source(null);
    from.resolve.mockRejectedValue(suiteError('TOOL_NOT_FOUND', 'git was not found'));
    await expect(pendingCommits(from, 'develop', LIVE, true)).rejects.toMatchObject({
      code: 'TOOL_NOT_FOUND',
    });
  });
});

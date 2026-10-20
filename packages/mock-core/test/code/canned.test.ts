import type { CodeRunEvent } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { cannedRun, type CannedContext } from '#mock-core/applets/code/canned';
import { CODE_SCRATCHPAD_IDS } from '#mock-core/applets/code/fixtures';
import { CONNECTION_IDS, setup } from '../helpers';
import { answerPrompts, inShop, runToEnd, SHOP, statusCodes } from './run-helpers';

// Query-lens design §3, C7 Task 1: the canned runs carry the lens's query facts.

const N_PLUS_ONE = 'User::all()->each(fn ($u) => $u->posts->count());';

const queries = (events: CodeRunEvent[]) => events.flatMap((e) => (e.type === 'query' ? [e] : []));

const ctx: CannedContext = {
  laravel: true,
  level: 'write',
  rollbackOptional: false,
  failure: null,
  name: 'users',
  facts: { connection: 'sqlite', driver: 'sqlite', database: '/tmp/app.sqlite' },
  delay: () => 0,
};
const eventsFor = (code: string, extra: Partial<CannedContext> = {}): CodeRunEvent[] =>
  cannedRun(code, { ...ctx, ...extra }).flatMap((step) => ('event' in step ? [step.event] : []));

describe('the N+1 showcase (Review Focus 1)', () => {
  it('streams one users select and three posts selects bound to 1, 2 and 3 on shop / local', async () => {
    const { core, close } = setup({ scenario: 'code' });
    const { events, finished } = await runToEnd(
      core,
      inShop('local', N_PLUS_ONE, { scratchpadId: CODE_SCRATCHPAD_IDS.users }),
    );
    const fact = {
      connection: 'sqlite',
      driver: 'sqlite',
      database: '~/Projects/shop/local.sqlite',
      origin: { file: 'code://users', line: 1 },
      scratchpadLine: 1,
      rows: null,
    };
    expect(queries(events)).toEqual([
      { type: 'query', sql: 'select * from "users"', bindings: [], timeMs: 0.5, ...fact },
      ...[1, 2, 3].map((id) => ({
        type: 'query',
        sql: 'select * from "posts" where "posts"."user_id" = ? and "posts"."user_id" is not null',
        bindings: [id],
        timeMs: 0.5,
        ...fact,
      })),
    ]);
    expect(queries(events).reduce((sum, q) => sum + q.timeMs, 0)).toBe(2);
    expect(statusCodes(events)).toEqual([
      'status:started',
      'query',
      'query',
      'query',
      'query',
      'result',
      'writes',
      'status:complete',
    ]);
    expect(events).toContainEqual({ type: 'result', node: { type: 'null' } });
    expect(finished.outcome).toBe('ok');
    close();
  });

  it('puts the origin on the line of the loop', () => {
    const [first] = queries(eventsFor(`$n = 1;\n\n${N_PLUS_ONE}`));
    expect(first).toMatchObject({ origin: { file: 'code://users', line: 3 }, scratchpadLine: 3 });
  });
});

describe('query facts per environment', () => {
  it("names the driver of the environment's linked connection and quotes in its dialect", async () => {
    const { core, close } = setup({ scenario: 'code' });
    answerPrompts(core);
    const staging = queries((await runToEnd(core, inShop('staging', N_PLUS_ONE))).events);
    expect(staging[0]).toMatchObject({
      sql: 'select * from `users`',
      connection: 'mysql',
      driver: 'mysql',
      database: 'shop',
    });
    const production = queries(
      (await runToEnd(core, inShop('production', N_PLUS_ONE, { level: 'readOnly' }))).events,
    );
    expect(production[1]).toMatchObject({
      sql: 'select * from "posts" where "posts"."user_id" = ? and "posts"."user_id" is not null',
      connection: 'pgsql',
      driver: 'pgsql',
      database: 'shop',
    });
    close();
  });

  it('uses sqlite without a linked connection or a Project', async () => {
    const { core, close } = setup({ scenario: 'code' });
    const folder = await runToEnd(core, {
      code: N_PLUS_ONE,
      level: 'write',
      target: { kind: 'local', path: '/Users/dev/Code/shop' },
    });
    expect(queries(folder.events)[0]).toMatchObject({
      sql: 'select * from "users"',
      connection: 'sqlite',
      driver: 'sqlite',
      database: null,
    });
    await core.projects.unlink({
      projectId: SHOP,
      environmentKey: 'local',
      applet: 'database',
      kind: 'connection',
      targetId: CONNECTION_IDS.localSqlite,
    });
    const unlinked = await runToEnd(core, inShop('local', N_PLUS_ONE));
    expect(queries(unlinked.events)[0]).toMatchObject({ driver: 'sqlite', database: null });
    close();
  });
});

describe('the other lens runs', () => {
  it('plays a slow query from an app file for Reports::', () => {
    const events = eventsFor('$x = 1;\nreturn Reports::activeUsers();');
    expect(queries(events)).toEqual([
      {
        type: 'query',
        sql: 'select count(*) as aggregate from "users" where "status" = ?',
        bindings: ['active'],
        timeMs: 250,
        connection: 'sqlite',
        driver: 'sqlite',
        database: '/tmp/app.sqlite',
        origin: { file: 'app/Support/Reports.php', line: 14 },
        scratchpadLine: 2,
        rows: null,
      },
    ]);
    expect(events).toContainEqual({ type: 'result', node: { type: 'int', value: '2' } });
  });

  it('fails on missing_table with the failing query on the exception', () => {
    const events = eventsFor("DB::select('select * from missing_table where id = ?', [5]);", {
      facts: { connection: 'mysql', driver: 'mysql', database: 'shop' },
    });
    const exception = events.find((e) => e.type === 'exception');
    expect(exception).toMatchObject({
      class: 'Illuminate\\Database\\QueryException',
      code: '42S02',
      query: {
        sql: 'select * from missing_table where id = ?',
        bindings: [5],
        connection: 'mysql',
        driver: 'mysql',
        database: 'shop',
      },
    });
    expect(exception?.type === 'exception' && exception.message).toContain('missing_table');
    expect(statusCodes(events).at(-1)).toBe('status:complete');
  });

  it('adds the facts to the C3 showcase, its SQL unchanged, and a hidden password to its user', () => {
    const events = eventsFor('User::latest()->first();', {
      facts: { connection: 'pgsql', driver: 'pgsql', database: 'shop' },
    });
    expect(queries(events).map((q) => q.sql)).toEqual([
      'select * from `users` order by `created_at` desc limit 1',
      'select * from `posts` where `posts`.`user_id` in (?)',
      'select count(*) as aggregate from `orders` where `user_id` = ? and `total` > ?',
    ]);
    for (const query of queries(events)) {
      expect(query).toMatchObject({
        connection: 'pgsql',
        driver: 'pgsql',
        database: 'shop',
        origin: { file: 'code://users', line: 1 },
        scratchpadLine: 1,
      });
    }
    const result = events.find((e) => e.type === 'result');
    if (result?.type !== 'result' || result.node.type !== 'model') throw new Error('expected a model');
    expect(result.node.hidden).toEqual(['password']);
    const password = result.node.attributes.find((a) => a.key === 'password')?.value;
    expect(password?.type === 'string' && password.value).toMatch(/^\$2y\$12\$/);
  });
});

describe('quoting', () => {
  it('doubles quote characters in a table name taken from the code', () => {
    const [mysql] = queries(
      eventsFor("DB::table('a`b')->delete();", {
        facts: { connection: 'mysql', driver: 'mysql', database: 'shop' },
      }),
    );
    expect(mysql?.sql).toBe('delete from `a``b` where `id` = ?');
  });
});

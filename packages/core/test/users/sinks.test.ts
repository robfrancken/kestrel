import { suiteError, type SecurityOperation } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { setupUsers } from './support';

// USR-2 (WP 5.11 plan §2.6 and §3, Task 4.6): a password never reaches a preview, a confirmation, a result, an
// error, a console entry, any other event, history, the timeline, the core's log or a session key. The fake driver
// gets the password in its SQL (it computes no verifier), which shows the test watches the path the password takes.

const MARKER = "Mark3r'-pa$$\\word";
const ESCAPED = ["Mark3r''-pa$$\\word", "Mark3r'-pa$$\\\\word", "Mark3r''-pa$$\\\\word"];

const holdsMarker = (value: unknown): boolean => {
  const text = JSON.stringify(value) ?? '';
  return [MARKER, ...ESCAPED].some(
    (form) => text.includes(form) || text.includes(JSON.stringify(form).slice(1, -1)),
  );
};

describe('passwords in every sink (USR-2)', () => {
  it('reach the driver and nothing else, on success and on failure', async () => {
    const t = await setupUsers();
    // A protected Project environment, so the timeline records the change.
    const timeline = await t.linkedProject();
    t.configure({ environment: 'production', safeMode: 'default' });

    // What the fake was sent, to prove the password went that way.
    const sent: string[] = [];
    t.fake.server.failures.execute = (sql) => {
      sent.push(sql);
      return null;
    };

    const ops: SecurityOperation[] = [
      {
        kind: 'createPrincipal',
        principal: { name: 'app', kind: 'user', canLogin: true, attributes: {}, password: MARKER },
      },
      { kind: 'setPassword', name: 'app', password: MARKER },
    ];
    const seen: unknown[] = [];
    seen.push(await t.preview(ops));
    const asked = await t.handlerApply(ops);
    seen.push(asked);
    if (!asked || !('token' in asked)) throw new Error('production asks before a user change');
    seen.push(await t.handlerApply(ops, asked.token));

    // A batch that fails with an error quoting the password (as a MySQL syntax error quotes the statement).
    t.configure({ safeMode: 'off' });
    t.fake.server.failures.execute = (sql) => {
      sent.push(sql);
      return sql.includes('WITH PASSWORD')
        ? suiteError('QUERY_ERROR', `syntax error near '${MARKER}'`, { detail: MARKER })
        : null;
    };
    seen.push(
      await t
        .apply([{ kind: 'setPassword', name: 'app', password: MARKER }])
        .catch((error: unknown) => error),
    );

    expect(sent.some((sql) => [MARKER, ...ESCAPED].some((form) => sql.includes(form)))).toBe(true);
    expect(seen.filter(holdsMarker)).toEqual([]);
    expect(t.events.sent.filter(holdsMarker)).toEqual([]);
    expect(t.consoleEntries().length).toBeGreaterThan(0);
    expect(t.logger.lines.filter(holdsMarker)).toEqual([]);
    expect(holdsMarker(t.store.history.search({ connectionId: 'conn-1', limit: 500 }))).toBe(false);
    expect(timeline().length).toBeGreaterThan(0);
    expect(timeline().filter(holdsMarker)).toEqual([]);
  });
});

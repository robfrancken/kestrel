import type { CodeBinding, CodeRunEvent, CodeValueNode } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { createRedactor, placeholderColumns, withoutValues } from '#core/applets/code/redact';

// Query-lens design §6.1 "Redaction" and "Kept values": what stored runs, the in-memory hour and exports hold.

const PEM = [
  '-----BEGIN RSA PRIVATE KEY-----',
  'MIIEowIBAAKCAQEAu1SU1LfVLPHCozMxH2Mo4lgOEePzNm0tRgeLezV6ffAt0gun',
  '-----END RSA PRIVATE KEY-----',
].join('\n');

const str = (value: string): Extract<CodeValueNode, { type: 'string' }> => ({
  type: 'string',
  value,
  length: value.length,
  truncated: false,
});
const KEY = { type: 'redacted', reason: 'key' } as const;
const HIDDEN = { type: 'redacted', reason: 'hidden' } as const;
const PATTERN = { type: 'redacted', reason: 'pattern' } as const;

const query = (sql: string, bindings: CodeBinding[], driver = 'mysql'): CodeRunEvent => ({
  type: 'query',
  sql,
  bindings,
  timeMs: 1,
  connection: 'mysql',
  driver,
});

/** One run's redactor over a list, checking the input is left as it was. */
function redacted(events: CodeRunEvent[]): CodeRunEvent[] {
  const before = structuredClone(events);
  const redact = createRedactor();
  const out = events.map((event) => redact(event));
  expect(events).toEqual(before);
  return out;
}

describe('redactEvent', () => {
  it('redacts values under secret-looking keys in arrays, objects, models and relations, at any depth', () => {
    const node: CodeValueNode = {
      type: 'array',
      count: 3,
      list: false,
      truncated: false,
      items: [
        { key: 'password', value: str('hunter2') },
        { key: 'name', value: str('Ada') },
        {
          key: 'headers',
          value: {
            type: 'array',
            count: 1,
            list: false,
            truncated: false,
            items: [{ key: 'Authorization', value: str('Bearer abc') }],
          },
        },
        {
          key: 'client',
          value: {
            type: 'object',
            class: 'App\\Client',
            id: 1,
            truncated: false,
            properties: [
              { name: 'api_key', visibility: 'private', value: str('k') },
              { name: 'url', visibility: 'public', value: str('https://x') },
            ],
          },
        },
        {
          key: 'user',
          value: {
            type: 'model',
            class: 'App\\Models\\User',
            id: 2,
            key: 1,
            exists: true,
            hidden: ['ssn'],
            truncated: false,
            attributes: [
              { key: 'email', value: str('ada@example.com') },
              { key: 'remember_token', value: str('t') },
              { key: 'ssn', value: str('123') },
            ],
            relations: [{ key: 'sessions', value: { type: 'null' } }],
          },
        },
      ],
    };
    const [out] = redacted([{ type: 'result', node }]);
    expect(out).toEqual({
      type: 'result',
      node: {
        ...node,
        items: [
          { key: 'password', value: KEY },
          { key: 'name', value: str('Ada') },
          {
            key: 'headers',
            value: { ...(node.items[2]?.value as object), items: [{ key: 'Authorization', value: KEY }] },
          },
          {
            key: 'client',
            value: {
              ...(node.items[3]?.value as object),
              properties: [
                { name: 'api_key', visibility: 'private', value: KEY },
                { name: 'url', visibility: 'public', value: str('https://x') },
              ],
            },
          },
          {
            key: 'user',
            value: {
              ...(node.items[4]?.value as object),
              attributes: [
                { key: 'email', value: str('ada@example.com') },
                { key: 'remember_token', value: KEY },
                { key: 'ssn', value: HIDDEN },
              ],
              relations: [{ key: 'sessions', value: KEY }],
            },
          },
        ],
      },
    });
  });

  it('redacts a key echoed over several output chunks, middle ones included, and nothing after its end', () => {
    const [begin, body, end] = PEM.split('\n') as [string, string, string];
    const out = (text: string) => ({ type: 'output', stream: 'stdout', text }) as const;
    const texts = redacted([
      out(`a ${begin}\n`),
      out(`${body}\n`),
      out(`${body}\n`),
      out(`${end}\nb`),
      out(body),
    ]).map((event) => (event.type === 'output' ? event.text : null));
    expect(texts).toEqual(['a [redacted]', '[redacted]', '[redacted]', '[redacted]\nb', body]);
  });

  it('redacts the password in a URL in string nodes, bindings, output and exception messages', () => {
    const url = 'mysql://forge:s3cret@db.internal:3306/app';
    const clean = 'mysql://forge:[redacted]@db.internal:3306/app';
    const previous = { class: 'PDOException', message: url, file: null, line: null };
    const settings = (value: CodeValueNode): CodeValueNode => ({
      type: 'array',
      count: 1,
      list: false,
      truncated: false,
      items: [{ key: 'url', value }],
    });
    expect(
      redacted([
        { type: 'dump', node: settings(str(url)) },
        query('insert into settings (dsn) values (?)', [url]),
        { type: 'output', stream: 'stdout', text: `DATABASE_URL=${url}\n` },
        exceptionEvent({ message: `could not connect to ${url}`, previous: [previous] }),
      ]),
    ).toEqual([
      { type: 'dump', node: settings({ ...str(url), value: clean }) },
      query('insert into settings (dsn) values (?)', [clean]),
      { type: 'output', stream: 'stdout', text: `DATABASE_URL=${clean}\n` },
      exceptionEvent({
        message: `could not connect to ${clean}`,
        previous: [{ ...previous, message: clean }],
      }),
    ]);
  });

  it('redacts a whole URL password with a slash or an @ in it, and one without a user name', () => {
    const cases = [
      ['mysql://u:a/b@h:3306/app', 'mysql://u:[redacted]@h:3306/app'],
      ['mysql://u:p@ss@h/app', 'mysql://u:[redacted]@h/app'],
      ['redis://:pw@cache:6379', 'redis://:[redacted]@cache:6379'],
      ['https://example.test:8080/docs', 'https://example.test:8080/docs'],
    ];
    const out = redacted(
      cases.map(([url]) => ({ type: 'output', stream: 'stdout', text: `url ${url} done` })),
    );
    expect(out.map((event) => (event.type === 'output' ? event.text : null))).toEqual(
      cases.map(([, clean]) => `url ${clean} done`),
    );
  });

  it('redacts a PGP private key block like a PEM key', () => {
    const pgp = [
      '-----BEGIN PGP PRIVATE KEY BLOCK-----',
      'lQOYBGU2kXQBCADM',
      '-----END PGP PRIVATE KEY BLOCK-----',
    ];
    const out = (text: string) => ({ type: 'output', stream: 'stdout', text }) as const;
    expect(
      redacted([
        { type: 'dump', node: str(pgp.join('\n')) },
        out(`a\n${pgp.join('\n')}\nb`),
        out(`${pgp[0]}\n`),
        out(`${pgp[1]}\n`),
        out(`${pgp[2]}\nc`),
      ]),
    ).toEqual([
      { type: 'dump', node: PATTERN },
      out('a\n[redacted]\nb'),
      out('[redacted]'),
      out('[redacted]'),
      out('[redacted]\nc'),
    ]);
  });

  it('redacts a PEM private key in a string node, in output and in exception messages', () => {
    const dump = { type: 'dump', node: str(`key: ${PEM}`) } as const;
    const output = { type: 'output', stream: 'stdout', text: `before\n${PEM}\nafter` } as const;
    // Output arrives in chunks: a key cut by a chunk boundary is redacted on both sides.
    const head = { type: 'output', stream: 'stdout', text: `x ${PEM.slice(0, 60)}` } as const;
    const tail = { type: 'output', stream: 'stdout', text: `${PEM.slice(60)}\ny` } as const;
    const exception = exceptionEvent({ message: `bad key ${PEM}` });
    expect(redacted([dump, output, head, tail, exception])).toEqual([
      { type: 'dump', node: PATTERN },
      { ...output, text: 'before\n[redacted]\nafter' },
      { ...head, text: 'x [redacted]' },
      { ...tail, text: '[redacted]\ny' },
      { ...exception, message: 'bad key [redacted]' },
    ]);
  });

  it('redacts bindings whose column looks secret, in queries and in a failing query, and then its messages', () => {
    const events = redacted([
      query('select * from users where email = ? and password = ?', ['a@b.c', 'hunter2']),
      query('insert into users (email, password) values (?, ?), (?, ?)', ['a', 'p1', 'b', 'p2']),
      query('update users set token = ? where id = ?', ['t', 7]),
      query('select * from tokens where api_key in (?, ?) and id = ?', ['k1', 'k2', 3]),
      exceptionEvent({
        message: "SQLSTATE[23000]: (SQL: insert into users (password) values ('hunter2'))",
        previous: [{ class: 'PDOException', message: "Duplicate entry 'hunter2'", file: null, line: null }],
        query: { sql: 'insert into users (password) values (?)', bindings: ['hunter2'], connection: 'mysql' },
      }),
      exceptionEvent({
        message: 'SQLSTATE[42S02]: no such table',
        query: { sql: 'select * from nope where id = ?', bindings: [1], connection: 'mysql' },
      }),
    ]);
    expect(events.map((event) => ('bindings' in event ? event.bindings : null))).toEqual([
      ['a@b.c', '[redacted]'],
      ['a', '[redacted]', 'b', '[redacted]'],
      ['[redacted]', 7],
      ['[redacted]', '[redacted]', 3],
      null,
      null,
    ]);
    expect(events[4]).toMatchObject({
      message: '[redacted]',
      previous: [{ message: '[redacted]' }],
      query: { bindings: ['[redacted]'] },
    });
    expect(events[5]).toMatchObject({ message: 'SQLSTATE[42S02]: no such table', query: { bindings: [1] } });
  });

  it('redacts every binding when the placeholders read differ from them, and bindings for secret JSON keys', () => {
    const events = redacted([
      // One placeholder read for two bindings: which value goes where is unknown.
      query("select * from users where note = 'a?b' and password = ?", ['x', 'hunter2']),
      query(`select * from users where json_unquote(json_extract(options, '$."api_key"')) = ? and id = ?`, [
        'k',
        1,
      ]),
      query(`select * from users where "options"->>'api_key' = ?`, ['k'], 'pgsql'),
      query('select * from users where json_extract(options, \'$."theme"\') in (?, ?)', ['dark', 'light']),
      exceptionEvent({
        message: "SQLSTATE[42S22]: (SQL: select * from users where note = 'a?b' and password = 'hunter2')",
        query: {
          sql: "select * from users where note = 'a?b' and password = ?",
          bindings: ['x', 'hunter2'],
          connection: 'mysql',
        },
      }),
    ]);
    expect(events.slice(0, 4).map((event) => ('bindings' in event ? event.bindings : null))).toEqual([
      ['[redacted]', '[redacted]'],
      ['[redacted]', 1],
      ['[redacted]'],
      ['dark', 'light'],
    ]);
    expect(events[4]).toMatchObject({
      message: '[redacted]',
      query: { bindings: ['[redacted]', '[redacted]'] },
    });
  });

  it('redacts every binding of SQL with a backslash, whose placeholders the session may read elsewhere', () => {
    // With NO_BACKSLASH_ESCAPES the session ends the string at `'C:\'`; sql-tools reads on and finds the `?` in `'?'`,
    // so one placeholder matches one binding by chance and the token's column is never seen.
    const sql = (column: string) => `select * from users where note = 'C:\\' and ${column} = ? and x = '?'`;
    const events = redacted([
      query(sql('token'), ['t0k3n']),
      query(sql('name'), ['Ada'], 'pgsql'),
      query(sql('name'), ['Ada'], 'sqlite'),
    ]);
    expect(events.map((event) => ('bindings' in event ? event.bindings : null))).toEqual([
      ['[redacted]'],
      ['[redacted]'],
      // SQLite never escapes, so its reading is the session's.
      ['Ada'],
    ]);
  });

  it('leaves events without secrets as they are', () => {
    const events: CodeRunEvent[] = [
      { type: 'status', code: 'started', detail: '8.3.0' },
      query('select * from users where id = ?', [1]),
      {
        type: 'writes',
        items: [{ connection: 'mysql', operation: 'update', table: 'users', statements: 1, rows: 2 }],
      },
      { type: 'result', node: { type: 'int', value: '2' } },
    ];
    expect(redacted(events)).toEqual(events);
  });
});

describe('placeholderColumns', () => {
  it('finds the column of each placeholder', () => {
    expect(
      placeholderColumns(
        'select * from users u where u.email = ? and `password` <> ? and id in (?, ?) and name like ?',
        'mysql',
      ),
    ).toEqual(['email', 'password', 'id', 'id', 'name']);
    expect(
      placeholderColumns(
        'insert into "users" ("email", "password") values (?, ?), (?, lower(?))',
        'postgres',
      ),
    ).toEqual(['email', 'password', 'email', 'password']);
    expect(placeholderColumns('update users set token = ?, name = ? where id = ?', 'sqlite')).toEqual([
      'token',
      'name',
      'id',
    ]);
    expect(placeholderColumns('select ? + 1, coalesce(?, 2)', 'generic')).toEqual([null, null]);
  });

  it('skips question marks in strings and comments, and reads Postgres ?? as an operator', () => {
    expect(
      placeholderColumns("select '?' as q, a /* ? */ from t -- ?\nwhere password = ?", 'postgres'),
    ).toEqual(['password']);
    expect(placeholderColumns("select data ?? 'k' from t where secret = ?", 'postgres')).toEqual(['secret']);
  });
});

describe('withoutValues', () => {
  it('keeps code facts and drops results, dumps, output, bindings and exception messages', () => {
    const events: CodeRunEvent[] = [
      { type: 'status', code: 'started', detail: '8.3.0' },
      { type: 'output', stream: 'stdout', text: 'hi' },
      { type: 'dump', node: str('x') },
      {
        ...query('select * from users where id = ?', [1]),
        origin: { file: 'code://a', line: 2 },
      } as CodeRunEvent,
      { type: 'writes', items: [] },
      exceptionEvent({
        message: 'boom 1',
        previous: [{ class: 'PDOException', message: 'inner 1', file: null, line: null }],
        query: { sql: 'select ?', bindings: [1], connection: 'mysql' },
      }),
      { type: 'result', node: str('y') },
      { type: 'status', code: 'complete' },
    ];
    const before = structuredClone(events);
    expect(withoutValues(events)).toEqual([
      events[0],
      { ...events[3], bindings: [] },
      events[4],
      {
        ...events[5],
        message: '',
        previous: [{ class: 'PDOException', message: '', file: null, line: null }],
        query: { sql: 'select ?', bindings: [], connection: 'mysql' },
      },
      events[7],
    ]);
    expect(events).toEqual(before);
  });
});

function exceptionEvent(extra: Partial<Extract<CodeRunEvent, { type: 'exception' }>>): CodeRunEvent {
  return {
    type: 'exception',
    class: 'Illuminate\\Database\\QueryException',
    message: 'boom',
    code: '0',
    file: 'code://users',
    line: 3,
    trace: [{ file: 'code://users', line: 3, call: 'fn', vendor: false }],
    previous: [],
    ...extra,
  };
}

describe('placeholderColumns on large input', () => {
  it('reads every token once, however many INSERTs there are', () => {
    const sql = `select ${Array.from({ length: 20_000 }, () => 'insert').join(' ')} where password = ?`;
    const started = performance.now();
    expect(placeholderColumns(sql, 'generic')).toEqual(['password']);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

describe('URL passwords in large output', () => {
  it('scrubs in one pass, however many URL starts there are', () => {
    const text = `${'//a:'.repeat(65_536)}@host`;
    const started = performance.now();
    const [event] = redacted([{ type: 'output', stream: 'stdout', text }]);
    expect(event).toEqual({ type: 'output', stream: 'stdout', text: '//a:[redacted]@host' });
    // A backtracking pattern took about two seconds here.
    expect(performance.now() - started).toBeLessThan(500);
  });
});

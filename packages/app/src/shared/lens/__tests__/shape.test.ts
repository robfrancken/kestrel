import { describe, expect, it } from 'vitest';

import { dialectForDriver, queryShape } from '../shape';

// Query-lens design §3.1 "Shape" and §3.6 "Unit (renderer)": the shape corpus, per dialect.

const shapeOf = (sql: string, dialect: Parameters<typeof queryShape>[1]): string =>
  queryShape(sql, dialect).shape;

describe('dialectForDriver', () => {
  it("maps Laravel's driver names to the tokeniser's dialects", () => {
    expect(dialectForDriver('pgsql')).toBe('postgres');
    expect(dialectForDriver('mysql')).toBe('mysql');
    expect(dialectForDriver('mariadb')).toBe('mariadb');
    expect(dialectForDriver('sqlite')).toBe('sqlite');
  });

  it('reads an unknown or missing driver as generic', () => {
    expect(dialectForDriver('sqlsrv')).toBe('generic');
    expect(dialectForDriver(undefined)).toBe('generic');
    expect(dialectForDriver('constructor')).toBe('generic');
  });
});

describe('queryShape on MySQL', () => {
  it('replaces string and number literals, keeps backtick identifiers and lower-cases keywords', () => {
    expect(shapeOf("SELECT * FROM `Users` WHERE `email` = 'a@b.test' AND `age` > 30", 'mysql')).toBe(
      'select * from `Users` where `email` = ? and `age` > ?',
    );
  });

  it('reads double quotes as a string, as MySQL does', () => {
    expect(shapeOf('select * from `users` where `name` = "linus"', 'mysql')).toBe(
      'select * from `users` where `name` = ?',
    );
  });

  it('collapses an IN list of literals or placeholders to one', () => {
    const one = shapeOf('select * from `posts` where `posts`.`user_id` in (?)', 'mysql');
    expect(one).toBe('select * from `posts` where `posts`.`user_id` in (?)');
    expect(shapeOf('select * from `posts` where `posts`.`user_id` in (?, ?, ?)', 'mysql')).toBe(one);
    expect(shapeOf('select * from `posts` where `posts`.`user_id` in (1, 2, -3)', 'mysql')).toBe(one);
  });

  it('collapses the rows of a multi-row insert to one', () => {
    const single = shapeOf('insert into `users` (`name`, `email`) values (?, ?)', 'mysql');
    expect(single).toBe('insert into `users` (`name`, `email`) values (?, ?)');
    expect(shapeOf('insert into `users` (`name`, `email`) values (?, ?), (?, ?), (?, ?)', 'mysql')).toBe(
      single,
    );
    expect(shapeOf("insert into `users` (`name`, `email`) values ('a', 'b'), ('c', 'd')", 'mysql')).toBe(
      single,
    );
  });

  it('drops comments, # comments included, and collapses whitespace', () => {
    expect(shapeOf('select /* hint */ *\n\t from `users` -- why\n where `id` = 1 # trailing', 'mysql')).toBe(
      'select * from `users` where `id` = ?',
    );
  });

  it('keeps LIMIT and OFFSET numbers', () => {
    expect(queryShape('select * from `users` limit 100 offset 200', 'mysql')).toEqual({
      shape: 'select * from `users` limit 100 offset 200',
      select: true,
      limit: 100,
      table: 'users',
    });
  });

  it("reads MySQL's LIMIT offset, count", () => {
    expect(queryShape('select * from `users` limit 200, 1', 'mysql')).toMatchObject({
      shape: 'select * from `users` limit 200, 1',
      limit: 1,
    });
  });

  it('reads MariaDB like MySQL', () => {
    expect(shapeOf('select * from `users` where `name` = "x" limit 5', 'mariadb')).toBe(
      'select * from `users` where `name` = ? limit 5',
    );
  });
});

describe('queryShape on Postgres', () => {
  it('replaces literals and $n placeholders, keeps double-quoted identifiers', () => {
    expect(
      shapeOf(`select * from "users" where "email" = $1 and "name" = 'O''Brien' and "id" > 7`, 'postgres'),
    ).toBe('select * from "users" where "email" = ? and "name" = ? and "id" > ?');
  });

  it('replaces dollar-quoted and E strings, and keeps casts', () => {
    expect(shapeOf("select $$a$$, E'b\\'c', '1'::int", 'postgres')).toBe('select ?, ?, ?::int');
  });

  it('collapses an IN list and drops nested block comments', () => {
    expect(
      shapeOf('select /* a /* b */ c */ * from "posts" where "user_id" in ($1, $2, $3)', 'postgres'),
    ).toBe('select * from "posts" where "user_id" in (?)');
  });

  it('collapses the rows of a multi-row insert to one', () => {
    expect(shapeOf('insert into "tags" ("name") values ($1), ($2), ($3) returning "id"', 'postgres')).toBe(
      'insert into "tags" ("name") values (?) returning "id"',
    );
  });

  it('keeps LIMIT and OFFSET numbers', () => {
    expect(
      queryShape('select * from "users" order by "id" asc limit 100 offset 0', 'postgres'),
    ).toMatchObject({
      shape: 'select * from "users" order by "id" asc limit 100 offset 0',
      limit: 100,
    });
  });
});

describe('queryShape on SQLite', () => {
  it('replaces named placeholders and keeps double-quoted and bracketed identifiers', () => {
    expect(shapeOf('select * from "users" where "id" = :id and [name] = @name and "age" = 3', 'sqlite')).toBe(
      'select * from "users" where "id" = ? and [name] = ? and "age" = ?',
    );
  });

  it('reads the table of a bracketed name', () => {
    expect(queryShape('select * from [users] limit 1', 'sqlite')).toMatchObject({ table: 'users', limit: 1 });
  });
});

describe('queryShape on the generic dialect', () => {
  it("keeps SQL Server's TOP and FETCH NEXT counts and its OFFSET", () => {
    expect(
      queryShape('select top 100 * from [users] where [id] > ? order by [id] asc', 'generic'),
    ).toMatchObject({
      shape: 'select top 100 * from [users] where [id] > ? order by [id] asc',
      limit: 100,
      table: 'users',
    });
    expect(
      queryShape('select * from [users] order by [id] offset 200 rows fetch next 100 rows only', 'generic'),
    ).toMatchObject({
      shape: 'select * from [users] order by [id] offset 200 rows fetch next 100 rows only',
      limit: 100,
    });
  });
});

describe('queryShape facts', () => {
  it('has no limit without a LIMIT, or with a bound one', () => {
    expect(queryShape('select * from "users"', 'postgres').limit).toBeNull();
    // Laravel inlines LIMIT numbers, so a bound LIMIT is rare: its value is unknown, read as no LIMIT.
    expect(queryShape('select * from "users" limit ?', 'postgres')).toMatchObject({
      shape: 'select * from "users" limit ?',
      limit: null,
    });
  });

  it('takes the largest LIMIT, a subquery’s included', () => {
    expect(
      queryShape(
        'select * from "users" where "id" = (select "user_id" from "posts" limit 1) limit 5',
        'postgres',
      ).limit,
    ).toBe(5);
  });

  it('tells SELECTs apart, a WITH … SELECT and a parenthesised union included', () => {
    expect(queryShape('select 1', 'postgres').select).toBe(true);
    expect(queryShape('with "t" as (select 1) select * from "t"', 'postgres').select).toBe(true);
    expect(queryShape('with recursive "t" ("n") as (select 1) select * from "t"', 'postgres').select).toBe(
      true,
    );
    expect(queryShape('(select 1) union (select 2)', 'postgres').select).toBe(true);
    expect(queryShape('with "t" as (select 1) insert into "x" select * from "t"', 'postgres').select).toBe(
      false,
    );
    expect(queryShape('insert into "users" ("name") values (?)', 'postgres').select).toBe(false);
    expect(queryShape('update "users" set "name" = ?', 'postgres').select).toBe(false);
  });

  it('names the first table after FROM, quotes removed and schema kept', () => {
    expect(queryShape('select * from "public"."users"', 'postgres').table).toBe('public.users');
    expect(queryShape('select * from `shop`.`orders`', 'mysql').table).toBe('shop.orders');
    expect(queryShape('select * from "a""b"', 'postgres').table).toBe('a"b');
    expect(queryShape('select * from posts', 'sqlite').table).toBe('posts');
    expect(queryShape('select count(*) as aggregate from `users` where `status` = ?', 'mysql').table).toBe(
      'users',
    );
  });

  it('prefers the outer FROM, and falls back to a nested one', () => {
    expect(queryShape('select extract(year from "created_at") from "posts"', 'postgres').table).toBe('posts');
    expect(
      queryShape('select exists(select * from "users" where "email" = ?) as "exists"', 'postgres').table,
    ).toBe('users');
  });

  it('has no table without FROM', () => {
    expect(queryShape('select ? as n', 'postgres').table).toBeNull();
    expect(queryShape('insert into "users" ("name") values (?)', 'postgres').table).toBeNull();
  });
});

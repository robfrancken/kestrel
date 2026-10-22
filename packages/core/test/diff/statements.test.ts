import type { ObjectKind } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { closesCleanly, sourceStatements } from '#core/diff/statements';
import { tableRef } from './models';

// What DDL read from a server may contribute to a script (WP 5.12 §3, review of #189): one statement that creates the
// item's own kind and name, then only COMMENT ON or ALTER of that same object. And no statement that ends inside an
// unterminated token, which would swallow the next one once the script is joined.

const own = (name: string, kind: ObjectKind) => tableRef(name, 'public', kind);

describe('sourceStatements', () => {
  const accepted: [string, string, ObjectKind, string][] = [
    ['a view', 'v', 'view', 'CREATE VIEW v AS SELECT 1'],
    [
      'a Postgres view with its comments',
      'v',
      'view',
      "CREATE OR REPLACE VIEW public.v AS\n SELECT 1 AS a;\n\nCOMMENT ON VIEW public.v IS 'x';\n\nCOMMENT ON COLUMN public.v.a IS 'y';",
    ],
    [
      'a MySQL view with its options',
      'v',
      'view',
      'CREATE ALGORITHM=UNDEFINED DEFINER=`root`@`%` SQL SECURITY DEFINER VIEW `shop`.`v` AS select 1 AS `x`',
    ],
    [
      'a materialized view',
      'mv',
      'materializedView',
      'CREATE MATERIALIZED VIEW public.mv AS\nSELECT 1\nWITH DATA;',
    ],
    [
      'a function',
      'add',
      'function',
      'CREATE OR REPLACE FUNCTION public.add(a integer)\n RETURNS integer\n LANGUAGE sql\nAS $function$ SELECT a $function$;',
    ],
    ['a MySQL procedure', 'p', 'procedure', 'CREATE DEFINER=`root`@`%` PROCEDURE `p`() SELECT 1'],
    [
      'a disabled Postgres trigger',
      't',
      'trigger',
      'CREATE TRIGGER t BEFORE INSERT ON public.orders FOR EACH ROW EXECUTE FUNCTION f();\n\nALTER TABLE public.orders DISABLE TRIGGER t;',
    ],
    ['a sequence', 's', 'sequence', 'CREATE SEQUENCE public.s AS bigint INCREMENT BY 1'],
    ['an enum', 'mood', 'type', "CREATE TYPE public.mood AS ENUM (\n    'ok'\n);"],
  ];
  for (const [what, name, kind, ddl] of accepted) {
    const dialect = what.startsWith('a MySQL') ? 'mysql' : 'postgres';
    it(`accepts ${what}`, () => expect(sourceStatements(ddl, dialect, own(name, kind))).not.toBeNull());
  }

  const refused: [string, string, ObjectKind, string][] = [
    ['another object’s name', 'v', 'view', 'CREATE VIEW other AS SELECT 1'],
    ['another kind', 'v', 'view', 'CREATE TABLE v (a int)'],
    ['a role', 'v', 'view', 'CREATE ROLE v'],
    [
      'a publication after the view',
      'v',
      'view',
      'CREATE VIEW v AS SELECT 1; CREATE PUBLICATION p FOR ALL TABLES',
    ],
    ['a drop after the view', 'v', 'view', 'CREATE VIEW v AS SELECT 1; DROP TABLE t'],
    ['a comment on another object', 'v', 'view', "CREATE VIEW v AS SELECT 1; COMMENT ON TABLE t IS 'x'"],
    ['an ALTER of a role of the same name', 'v', 'view', 'CREATE VIEW v AS SELECT 1; ALTER ROLE v SUPERUSER'],
    ['a plain view for a materialized one', 'mv', 'materializedView', 'CREATE VIEW mv AS SELECT 1'],
    [
      'an index after a materialized view',
      'mv',
      'materializedView',
      'CREATE MATERIALIZED VIEW mv AS SELECT 1; CREATE INDEX i ON mv (a)',
    ],
    ['an event trigger', 't', 'trigger', 'CREATE EVENT TRIGGER t ON ddl_command_start EXECUTE FUNCTION f()'],
    [
      'a procedure for a function',
      'add',
      'function',
      'CREATE PROCEDURE add() LANGUAGE sql AS $$ SELECT 1 $$',
    ],
    ['a composite type for an enum', 'mood', 'type', 'CREATE TYPE public.mood AS (a int)'],
    [
      'a second CREATE of the same object',
      'v',
      'view',
      'CREATE VIEW v AS SELECT 1; CREATE VIEW v AS SELECT 2',
    ],
    ['nothing', 'v', 'view', '  '],
  ];
  for (const [what, name, kind, ddl] of refused)
    it(`refuses ${what}`, () => expect(sourceStatements(ddl, 'postgres', own(name, kind))).toBeNull());
});

describe('closesCleanly', () => {
  const cases: [string, string, boolean][] = [
    ['a whole statement', 'SELECT 1', true],
    ['one ending in a line comment', 'SELECT 1 -- note', true],
    ['an unterminated string', "SELECT 'abc", false],
    ['a string whose last quote is escaped', "SELECT 'abc''", false],
    ['an unterminated block comment', 'SELECT 1 /* note', false],
    ['an unterminated dollar quote', 'SELECT $$abc', false],
    ['an unterminated quoted name', 'SELECT "abc', false],
  ];
  for (const [what, sql, clean] of cases)
    it(`${clean ? 'accepts' : 'refuses'} ${what}`, () => expect(closesCleanly(sql, 'postgres')).toBe(clean));
});

import type { ObjectRef } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { defineFeature } from '#app/shell/types';
import { editableDefinition, rewriteDefinition } from '../composables/definition';
import { CONNECTION_IDS, eventually, findRef, mountStructure, type TestApp } from './helpers';

// WP 2.4 item 6 (acceptance criterion 5): "Edit definition" opens a runnable query tab with the definition from
// schema.ddl: CREATE OR REPLACE on Postgres, DROP … IF EXISTS plus a DELIMITER block for MySQL and MariaDB routines.

vi.setConfig({ testTimeout: 60_000 });

const ref = (kind: ObjectRef['kind'], name: string, database: string | null = 'shop'): ObjectRef => ({
  connectionId: 'c',
  database,
  schema: kind === 'trigger' ? null : 'public',
  name,
  kind,
});

describe('rewriteDefinition', () => {
  it('rewrites Postgres views and routines to CREATE OR REPLACE', () => {
    expect(rewriteDefinition('CREATE VIEW public.v AS\nSELECT 1;', ref('view', 'v'), 'postgres')).toBe(
      'CREATE OR REPLACE VIEW public.v AS\nSELECT 1;',
    );
    expect(
      rewriteDefinition('CREATE RECURSIVE VIEW public.v AS SELECT 1;', ref('view', 'v'), 'postgres'),
    ).toBe('CREATE OR REPLACE RECURSIVE VIEW public.v AS SELECT 1;');
    const fn = 'CREATE FUNCTION public.f(a integer)\nRETURNS integer LANGUAGE sql AS $$ SELECT a $$;';
    expect(rewriteDefinition(fn, ref('function', 'f'), 'postgres')).toBe(
      fn.replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION'),
    );
    const already = 'CREATE OR REPLACE PROCEDURE public.p() LANGUAGE sql AS $$ SELECT 1 $$;';
    expect(rewriteDefinition(already, ref('procedure', 'p'), 'postgres')).toBe(already);
  });

  // WP 5.6: CockroachDB and Amazon Redshift write views and routines as Postgres does, in schemas.
  it('rewrites CockroachDB’s and Redshift’s views and routines to CREATE OR REPLACE, as Postgres’s', () => {
    for (const engine of ['cockroachdb', 'redshift']) {
      expect(rewriteDefinition('CREATE VIEW public.v AS SELECT 1;', ref('view', 'v'), engine), engine).toBe(
        'CREATE OR REPLACE VIEW public.v AS SELECT 1;',
      );
      const proc = 'CREATE PROCEDURE public.p() AS $$ BEGIN END; $$ LANGUAGE plpgsql;';
      expect(rewriteDefinition(proc, ref('procedure', 'p'), engine), engine).toBe(
        proc.replace('CREATE PROCEDURE', 'CREATE OR REPLACE PROCEDURE'),
      );
    }
  });

  // WP 5.5 (plan §2.17): ClickHouse replaces views and functions; a materialized view can't be replaced.
  it('rewrites ClickHouse views and functions to CREATE OR REPLACE, and opens materialized views as reported', () => {
    const chRef = (kind: ObjectRef['kind'], name: string): ObjectRef => ({
      ...ref(kind, name, 'db'),
      schema: null,
    });
    expect(rewriteDefinition('CREATE VIEW db.v AS SELECT 1', chRef('view', 'v'), 'clickhouse')).toBe(
      'CREATE OR REPLACE VIEW db.v AS SELECT 1',
    );
    expect(
      rewriteDefinition('CREATE FUNCTION plus1 AS x -> (x + 1)', chRef('function', 'plus1'), 'clickhouse'),
    ).toBe('CREATE OR REPLACE FUNCTION plus1 AS x -> (x + 1)');
    const mv = 'CREATE MATERIALIZED VIEW db.mv TO db.totals AS SELECT id, sum(n) AS n FROM db.t GROUP BY id';
    expect(rewriteDefinition(mv, chRef('materializedView', 'mv'), 'clickhouse')).toBe(
      `-- ClickHouse can't replace a materialized view: change its query with ALTER TABLE \`db\`.\`mv\` MODIFY QUERY.\n${mv}`,
    );
  });

  it('keeps leading comments and whitespace', () => {
    expect(rewriteDefinition('-- a view\n  create view v as select 1;', ref('view', 'v'), 'postgres')).toBe(
      '-- a view\n  create OR REPLACE view v as select 1;',
    );
  });

  it('wraps MySQL and MariaDB routines in DROP … IF EXISTS and a DELIMITER block', () => {
    const body =
      'CREATE DEFINER=`root`@`%` FUNCTION `order_total`(o INT) RETURNS decimal(10,2)\nBEGIN\n  RETURN 1;\nEND;';
    expect(rewriteDefinition(body, ref('function', 'order_total'), 'mysql')).toBe(
      [
        'DROP FUNCTION IF EXISTS `shop`.`order_total`;',
        '',
        'DELIMITER $$',
        'CREATE DEFINER=`root`@`%` FUNCTION `order_total`(o INT) RETURNS decimal(10,2)\nBEGIN\n  RETURN 1;\nEND$$',
        'DELIMITER ;',
        '',
      ].join('\n'),
    );
    expect(
      rewriteDefinition('CREATE PROCEDURE p()\nBEGIN\nEND', ref('procedure', 'p', null), 'mariadb'),
    ).toBe(
      'DROP PROCEDURE IF EXISTS `p`;\n\nDELIMITER $$\nCREATE PROCEDURE p()\nBEGIN\nEND$$\nDELIMITER ;\n',
    );
  });

  it('replaces MySQL views and recreates SQLite views and triggers', () => {
    expect(
      rewriteDefinition('CREATE ALGORITHM=UNDEFINED VIEW `v` AS select 1', ref('view', 'v'), 'mysql'),
    ).toBe('CREATE OR REPLACE ALGORITHM=UNDEFINED VIEW `v` AS select 1');
    expect(rewriteDefinition('CREATE VIEW v AS SELECT 1;', ref('view', 'v', 'main'), 'sqlite')).toBe(
      'DROP VIEW IF EXISTS "main"."v";\nCREATE VIEW v AS SELECT 1;',
    );
    expect(
      rewriteDefinition(
        'CREATE TRIGGER t AFTER INSERT ON x BEGIN SELECT 1; END;',
        ref('trigger', 't', 'main'),
        'sqlite',
      ),
    ).toBe('DROP TRIGGER IF EXISTS "main"."t";\nCREATE TRIGGER t AFTER INSERT ON x BEGIN SELECT 1; END;');
  });

  // WP 5.3 plan §2.16: SQL Server's CREATE OR ALTER keeps the object's permissions, as a DROP wouldn't.
  it('rewrites SQL Server views, routines and triggers to CREATE OR ALTER', () => {
    const tsql = (kind: ObjectRef['kind']) => ({ ...ref(kind, 'x'), schema: 'dbo' });
    expect(rewriteDefinition('CREATE VIEW [dbo].[v] AS SELECT 1\nGO\n', tsql('view'), 'sqlserver')).toBe(
      'CREATE OR ALTER VIEW [dbo].[v] AS SELECT 1\nGO\n',
    );
    expect(rewriteDefinition('create proc dbo.p AS SELECT 1', tsql('procedure'), 'sqlserver')).toBe(
      'create OR ALTER proc dbo.p AS SELECT 1',
    );
    expect(
      rewriteDefinition(
        '-- totals\nCREATE FUNCTION dbo.f() RETURNS int AS BEGIN RETURN 1 END',
        tsql('function'),
        'sqlserver',
      ),
    ).toBe('-- totals\nCREATE OR ALTER FUNCTION dbo.f() RETURNS int AS BEGIN RETURN 1 END');
    expect(
      rewriteDefinition(
        'CREATE TRIGGER dbo.t ON dbo.o AFTER INSERT AS SELECT 1',
        tsql('trigger'),
        'sqlserver',
      ),
    ).toBe('CREATE OR ALTER TRIGGER dbo.t ON dbo.o AFTER INSERT AS SELECT 1');
    const written = 'CREATE OR ALTER VIEW dbo.v AS SELECT 1';
    expect(rewriteDefinition(written, tsql('view'), 'sqlserver')).toBe(written);
  });

  it('knows which objects have an editable definition', () => {
    for (const kind of ['view', 'materializedView', 'function', 'procedure', 'trigger'] as const)
      expect(editableDefinition(kind)).toBe(true);
    for (const kind of ['table', 'schema', 'database', 'index', 'sequence'] as const)
      expect(editableDefinition(kind)).toBe(false);
  });
});

describe('structure.editDefinition', () => {
  let app: TestApp | null = null;
  afterEach(() => {
    app?.unmount();
    app = null;
  });

  const opened: { sql?: string; connectionId?: string }[] = [];
  const queryFeature = defineFeature({
    id: 'query-stub',
    commands: [
      {
        id: 'query.newTab',
        title: 'query-stub.newTab',
        run: (args: { sql?: string; connectionId?: string }) => void opened.push(args),
      },
    ],
  });

  it('is hidden until a query tab can be opened', async () => {
    app = await mountStructure(CONNECTION_IDS.prodEu);
    const command = app.shell.commands.get('structure.editDefinition');
    expect(command?.when?.(app.shell.context.view)).toBe(false);
  });

  it('opens a query tab with the Postgres definition rewritten for replacing', async () => {
    opened.length = 0;
    app = await mountStructure(CONNECTION_IDS.prodEu, [queryFeature]);
    const command = app.shell.commands.get('structure.editDefinition');
    expect(command?.when?.(app.shell.context.view)).toBe(true);
    for (const name of ['active_products', 'order_total', 'refresh_monthly_sales']) {
      const target = await findRef(app, CONNECTION_IDS.prodEu, name);
      await app.shell.featureContext.commands.execute('structure.editDefinition', { ref: target });
    }
    await eventually(() => expect(opened).toHaveLength(3));
    expect(opened[0]?.sql).toMatch(/^CREATE OR REPLACE VIEW/);
    expect(opened[0]?.connectionId).toBe(CONNECTION_IDS.prodEu);
    expect(opened[1]?.sql).toMatch(/^CREATE OR REPLACE FUNCTION/);
    expect(opened[2]?.sql).toMatch(/^CREATE OR REPLACE PROCEDURE/);
  });

  it('opens MySQL routines as DROP … IF EXISTS plus a DELIMITER block', async () => {
    opened.length = 0;
    app = await mountStructure(CONNECTION_IDS.stagingShop, [queryFeature]);
    const target = await findRef(app, CONNECTION_IDS.stagingShop, 'refresh_monthly_sales');
    await app.shell.featureContext.commands.execute('structure.editDefinition', { ref: target });
    await eventually(() => expect(opened).toHaveLength(1));
    expect(opened[0]?.sql).toMatch(
      /^DROP PROCEDURE IF EXISTS `shop`\.`refresh_monthly_sales`;\n\nDELIMITER \$\$\n/,
    );
    expect(opened[0]?.sql).toMatch(/\$\$\nDELIMITER ;\n$/);
  });
});

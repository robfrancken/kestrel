import type { ObjectRef, TableStructure } from '@suite/contracts';
import type { IntrospectOptions } from '@suite/driver-api';

import type { Catalog } from '#driver-postgres/introspect/catalog';
import { COMPLETION_CAP_BYTES } from '#driver-postgres/introspect/completion';
import { loadTableCatalog } from '#driver-postgres/introspect/table';
import { PostgresIntrospector } from '#driver-postgres/introspector';
import { COCKROACH_CATALOG_SQL } from './catalog-sql';
import { cockroachDdl, showCreate, showsCreate, triggerOn } from './ddl';
import { cockroachStructure } from './table';

// The CockroachDB Introspector (WP 5.6 plan §2.2, Task 4.2): Postgres's over CockroachDB's catalog queries, with its
// hidden keys left out, triggers read with SHOW CREATE TRIGGER, and DDL as CockroachDB writes it.

export class CockroachIntrospector extends PostgresIntrospector {
  constructor(catalog: Catalog) {
    super(catalog, COMPLETION_CAP_BYTES, COCKROACH_CATALOG_SQL);
  }

  override async table(ref: ObjectRef, opts?: IntrospectOptions): Promise<TableStructure> {
    const catalog = this.on(opts);
    const table = await loadTableCatalog(catalog, this.sql, ref);
    const { schema, name } = table.relation;
    const triggers = await Promise.all(
      table.triggers.map(async (trigger) => ({
        ...trigger,
        definition: (await showCreate(catalog, triggerOn(trigger.name, schema, name))).join('\n\n'),
      })),
    );
    return cockroachStructure(this.catalog.database, { ...table, triggers });
  }

  override ddl(ref: ObjectRef, opts?: IntrospectOptions): Promise<string> {
    return showsCreate(ref.kind) ? cockroachDdl(this.on(opts), this.sql, ref) : super.ddl(ref, opts);
  }
}

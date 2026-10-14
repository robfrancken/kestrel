# Foreign keys (`shared/foreign-keys`)

Database 1.x §3 (WP 10.1): DATA-7, DATA-12, DATA-13. Any feature may import it (a carve-out from WP 0.4's
`shared/`, like `shared/edits`). It knows tables only through `TableStructure` and the core's `table.*` reads; the
owner of a grid (the table browser) wires it to its rows and publishes it through `ActiveRow`.

## The other table

```ts
import { referencedRowTarget, relatedRef } from '../shared/foreign-keys';

const schemas = ctx.context.get('connection.capabilities')?.schemas ?? true;
relatedRef(from, { schema: fk.referencedSchema, table: fk.referencedTable }, schemas);
```

`relatedRef` is the `ObjectRef` of a table a foreign key (or a `referencedBy` entry) names. On engines with schemas
the name's `schema` is a schema; MySQL and MariaDB have none and report the **other database** there (null when it
is this one), so it becomes `database`. SQLite keeps its own database. Open referenced row (DATA-7), the picker and
Referenced by all use it, so a cross-database key on MySQL opens the right table.

`referencedRowTarget` is Open referenced row: the referenced table filtered with `eq` on every referenced column,
from this row's values of every column of the key; null when a value is NULL or the column is in no key.

## Filters

`filters.ts` builds the only filters this module sends: `eq`, `in`, `contains` and nested `and`/`or` groups, never
`raw` and never SQL text (SAFE-3).

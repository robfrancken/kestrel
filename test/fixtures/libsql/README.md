# libSQL fixtures (WP 5.7)

`vector.db` is a file libSQL wrote: a `docs` table (`id`, `title`, `emb F32_BLOB(3)`) with a libSQL vector index,
`docs_emb`, and two rows. libSQL keeps the index in ordinary tables, `docs_emb_shadow` (with its index
`docs_emb_shadow_idx`) and `libsql_vector_meta_shadow`, which SQLite sees as its own. The SQLite driver's tests
(`packages/driver-sqlite/test/introspect.test.ts`) open a copy: the explorer must list `docs` and `docs_emb` only, and
a write to `docs` must fail with the hint to open the file through a libSQL server.

It is checked in because only libSQL's native build can make it, and nothing in this repo depends on that. To make
it again, in an empty folder outside the repo, run `npm install libsql@0.5.29`, then `node make-vector-db.cjs .
vector.db` with this script:

```js
// make-vector-db.cjs: node make-vector-db.cjs <folder with libsql installed> <output file>
const { createRequire } = require('node:module');
const path = require('node:path');
const Database = createRequire(path.join(path.resolve(process.argv[2]), 'package.json'))('libsql');
const db = new Database(process.argv[3]);
db.exec(`CREATE TABLE docs (id INTEGER PRIMARY KEY, title TEXT NOT NULL, emb F32_BLOB(3));
CREATE INDEX docs_emb ON docs (libsql_vector_idx(emb));
INSERT INTO docs (title, emb) VALUES ('first', vector32('[1,2,3]')), ('second', vector32('[4,5,6]'));`);
db.close();
```

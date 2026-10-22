// The standard fixture objects (spec 02 §7.6) as DuckDB can hold them (WP 5.4 plan §2.12): foreign keys without
// ON DELETE actions, which DuckDB refuses; no trigger, routine or materialized view. The introspection tests and the
// conformance fixture share them.

export const BIG_TABLE_ROWS = 100_000;

export const SETUP_SQL = [
  "CREATE TYPE suite_mood AS ENUM ('happy', 'sad')",
  'CREATE SEQUENCE suite_seq',
  `CREATE TABLE suite_customers (
  id INTEGER PRIMARY KEY,
  email VARCHAR NOT NULL UNIQUE,
  name VARCHAR,
  mood suite_mood
)`,
  "COMMENT ON TABLE suite_customers IS 'Customers of the conformance suite'",
  "COMMENT ON COLUMN suite_customers.email IS 'Where receipts go'",
  `CREATE TABLE suite_orders (
  id INTEGER PRIMARY KEY DEFAULT nextval('suite_seq'),
  customer_id INTEGER NOT NULL REFERENCES suite_customers (id),
  placed DATE NOT NULL,
  total DECIMAL(10,2) NOT NULL DEFAULT 0,
  note VARCHAR,
  CONSTRAINT suite_orders_total_positive CHECK (total >= 0)
)`,
  'CREATE INDEX suite_orders_customer_placed ON suite_orders (customer_id, placed)',
  `CREATE TABLE suite_types (
  id INTEGER PRIMARY KEY DEFAULT nextval('suite_seq'),
  c_integer INTEGER,
  c_bigint BIGINT,
  c_hugeint HUGEINT,
  c_double DOUBLE,
  c_decimal DECIMAL(18,4),
  c_varchar VARCHAR,
  c_blob BLOB,
  c_bool BOOLEAN,
  c_date DATE,
  c_time TIME,
  c_timestamp TIMESTAMP,
  c_timestamptz TIMESTAMPTZ,
  c_interval INTERVAL,
  c_uuid UUID,
  c_json JSON,
  c_list INTEGER[],
  c_struct STRUCT(a INTEGER, b VARCHAR),
  c_map MAP(VARCHAR, INTEGER),
  c_mood suite_mood
)`,
  'INSERT INTO suite_types (id) VALUES (0)',
  'CREATE TABLE suite_nokey (a VARCHAR, b INTEGER)',
  "INSERT INTO suite_nokey VALUES ('x', 1), ('x', 1)",
  'CREATE TABLE suite_big (id INTEGER PRIMARY KEY, label VARCHAR NOT NULL)',
  `INSERT INTO suite_big SELECT i, 'row ' || i FROM range(1, ${BIG_TABLE_ROWS + 1}) t(i)`,
  `CREATE VIEW suite_view AS SELECT c.id, c.email, count(o.id) AS orders FROM suite_customers c
  LEFT JOIN suite_orders o ON o.customer_id = c.id GROUP BY c.id, c.email`,
  'CREATE SCHEMA suite_other',
  'CREATE TABLE suite_other.suite_customers (id INTEGER PRIMARY KEY, other_only VARCHAR)',
  `CREATE TABLE "Weird ""Name"" Tbl" ("Spaced ""Col"" ü" VARCHAR)`,
  "INSERT INTO suite_customers (id, email, name, mood) VALUES (1, 'ann@example.com', 'Ann', 'happy'), " +
    "(2, 'bob@example.com', 'Bob', NULL)",
  "INSERT INTO suite_orders (customer_id, placed, total) VALUES (1, '2026-09-30', 12.5), (2, '2026-10-01', 3)",
];

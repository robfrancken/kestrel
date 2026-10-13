CREATE SCHEMA suite_other;
CREATE TYPE suite_mood AS ENUM ('sad', 'ok', 'happy');
CREATE SEQUENCE suite_seq START 10;
CREATE TABLE suite_customers (
  id integer PRIMARY KEY,
  email text UNIQUE NOT NULL,
  note text,
  mood suite_mood DEFAULT 'ok'
);
COMMENT ON TABLE suite_customers IS 'Customers; with a semicolon and ''quotes''';
COMMENT ON COLUMN suite_customers.email IS 'E-mail -- not a comment /* nor this */';
CREATE TABLE suite_orders (
  id serial PRIMARY KEY,
  customer_id integer NOT NULL REFERENCES suite_customers (id) ON DELETE CASCADE,
  total numeric(10, 2) CHECK (total >= 0),
  placed_at timestamptz DEFAULT now()
);
CREATE INDEX suite_orders_cust_placed ON suite_orders (customer_id, placed_at);
CREATE TABLE suite_nokey (a int, b text);
CREATE TABLE suite_other.suite_customers (id int PRIMARY KEY, name text);
CREATE TABLE "Weird ""Name"" Tbl" ("Spaced Col" text, "ünï;cödé" int);
CREATE VIEW suite_view AS SELECT id, email FROM suite_customers WHERE note <> ';';
CREATE MATERIALIZED VIEW suite_matview AS SELECT customer_id, sum(total) AS total FROM suite_orders GROUP BY customer_id;
CREATE FUNCTION suite_fn(x int) RETURNS int LANGUAGE plpgsql AS $$
BEGIN
  -- a comment; inside the body
  IF x > 0 THEN
    RETURN x * 2;
  END IF;
  RETURN 'a;b'::text = 'x' AND $tag$ nested $tag$ = 'y';
END;
$$;
CREATE FUNCTION suite_atomic(a int, b int) RETURNS int LANGUAGE sql
BEGIN ATOMIC
  SELECT CASE WHEN a > b THEN a ELSE b END;
END;
CREATE PROCEDURE suite_proc(n int) LANGUAGE plpgsql AS $body$
BEGIN
  INSERT INTO suite_nokey VALUES (n, 'x;y');
END
$body$;
CREATE FUNCTION suite_trg_fn() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.total := coalesce(NEW.total, 0); RETURN NEW; END $$;
CREATE TRIGGER suite_trg BEFORE INSERT ON suite_orders FOR EACH ROW EXECUTE FUNCTION suite_trg_fn();
CREATE RULE suite_nokey_log AS ON DELETE TO suite_nokey DO ALSO (INSERT INTO suite_nokey VALUES (0, 'deleted'); INSERT INTO suite_nokey VALUES (1, 'twice'));
INSERT INTO suite_customers VALUES (1, 'a@example.com', E'tab\there; and a \\ backslash', 'happy'), (2, 'b@example.com', 'it''s; fine', 'sad'), (3, 'c@example.com', NULL, 'ok');
INSERT INTO suite_orders (customer_id, total) VALUES (1, 10.5), (2, 20), (3, 0);
INSERT INTO suite_nokey VALUES (5, E'multi\nline;\n\\.\nnot the end');
INSERT INTO suite_other.suite_customers VALUES (1, 'other');
INSERT INTO "Weird ""Name"" Tbl" VALUES ('x;y', 1);
REFRESH MATERIALIZED VIEW suite_matview;

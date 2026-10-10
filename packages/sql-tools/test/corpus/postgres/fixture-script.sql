CREATE SCHEMA ft_other;
CREATE TYPE ft_mood AS ENUM ('sad', 'ok', 'happy');
CREATE SEQUENCE ft_seq START 10;
CREATE TABLE ft_customers (
  id integer PRIMARY KEY,
  email text UNIQUE NOT NULL,
  note text,
  mood ft_mood DEFAULT 'ok'
);
COMMENT ON TABLE ft_customers IS 'Customers; with a semicolon and ''quotes''';
COMMENT ON COLUMN ft_customers.email IS 'E-mail -- not a comment /* nor this */';
CREATE TABLE ft_orders (
  id serial PRIMARY KEY,
  customer_id integer NOT NULL REFERENCES ft_customers (id) ON DELETE CASCADE,
  total numeric(10, 2) CHECK (total >= 0),
  placed_at timestamptz DEFAULT now()
);
CREATE INDEX ft_orders_cust_placed ON ft_orders (customer_id, placed_at);
CREATE TABLE ft_nokey (a int, b text);
CREATE TABLE ft_other.ft_customers (id int PRIMARY KEY, name text);
CREATE TABLE "Weird ""Name"" Tbl" ("Spaced Col" text, "ünï;cödé" int);
CREATE VIEW ft_view AS SELECT id, email FROM ft_customers WHERE note <> ';';
CREATE MATERIALIZED VIEW ft_matview AS SELECT customer_id, sum(total) AS total FROM ft_orders GROUP BY customer_id;
CREATE FUNCTION ft_fn(x int) RETURNS int LANGUAGE plpgsql AS $$
BEGIN
  -- a comment; inside the body
  IF x > 0 THEN
    RETURN x * 2;
  END IF;
  RETURN 'a;b'::text = 'x' AND $tag$ nested $tag$ = 'y';
END;
$$;
CREATE FUNCTION ft_atomic(a int, b int) RETURNS int LANGUAGE sql
BEGIN ATOMIC
  SELECT CASE WHEN a > b THEN a ELSE b END;
END;
CREATE PROCEDURE ft_proc(n int) LANGUAGE plpgsql AS $body$
BEGIN
  INSERT INTO ft_nokey VALUES (n, 'x;y');
END
$body$;
CREATE FUNCTION ft_trg_fn() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.total := coalesce(NEW.total, 0); RETURN NEW; END $$;
CREATE TRIGGER ft_trg BEFORE INSERT ON ft_orders FOR EACH ROW EXECUTE FUNCTION ft_trg_fn();
CREATE RULE ft_nokey_log AS ON DELETE TO ft_nokey DO ALSO (INSERT INTO ft_nokey VALUES (0, 'deleted'); INSERT INTO ft_nokey VALUES (1, 'twice'));
INSERT INTO ft_customers VALUES (1, 'a@example.com', E'tab\there; and a \\ backslash', 'happy'), (2, 'b@example.com', 'it''s; fine', 'sad'), (3, 'c@example.com', NULL, 'ok');
INSERT INTO ft_orders (customer_id, total) VALUES (1, 10.5), (2, 20), (3, 0);
INSERT INTO ft_nokey VALUES (5, E'multi\nline;\n\\.\nnot the end');
INSERT INTO ft_other.ft_customers VALUES (1, 'other');
INSERT INTO "Weird ""Name"" Tbl" VALUES ('x;y', 1);
REFRESH MATERIALIZED VIEW ft_matview;

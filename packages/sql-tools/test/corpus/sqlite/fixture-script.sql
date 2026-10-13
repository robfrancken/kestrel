CREATE TABLE suite_customers (id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, note TEXT);
CREATE TABLE suite_orders (id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES suite_customers (id) ON DELETE CASCADE, total REAL CHECK (total >= 0), placed_at TEXT);
CREATE INDEX suite_orders_cust_placed ON suite_orders (customer_id, placed_at);
CREATE TABLE suite_nokey (a INT, b TEXT);
CREATE TABLE "Weird ""Name"" Tbl" ("Spaced Col" TEXT, [ünï;cödé] INT, `back;tick` INT);
CREATE VIEW suite_view AS SELECT id, email FROM suite_customers WHERE note <> ';';
CREATE TRIGGER suite_trg AFTER INSERT ON suite_orders FOR EACH ROW
WHEN NEW.total > 0
BEGIN
  INSERT INTO suite_nokey VALUES (NEW.id, 'order;' || CASE WHEN NEW.total > 100 THEN 'big' ELSE 'small' END);
  UPDATE suite_customers SET note = 'has orders' WHERE id = NEW.customer_id;
END;
CREATE TEMP TRIGGER suite_trg2 BEFORE DELETE ON suite_customers BEGIN SELECT RAISE(ABORT, 'no; deleting'); END;
INSERT INTO suite_customers VALUES (1, 'a@example.com', 'it''s; fine'), (2, 'b@example.com', 'multi
line; -- not a comment
/* nor this */'), (3, 'c@example.com', NULL);
INSERT INTO suite_orders (customer_id, total, placed_at) VALUES (1, 10.5, '2026-01-02'), (2, 200, '2026-01-03');
INSERT INTO "Weird ""Name"" Tbl" VALUES ('x;y', 1, 2);
INSERT INTO suite_nokey VALUES (9, 'multi
line; -- not a comment
/* nor this */ END; BEGIN');
CREATE TRIGGER suite_trg3 BEFORE UPDATE ON suite_nokey BEGIN
  SELECT CASE WHEN NEW.a < 0 THEN RAISE(ABORT, 'negative; no') END;
END;

PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE suite_customers (id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, note TEXT);
INSERT INTO suite_customers VALUES(1,'a@example.com','has orders');
INSERT INTO suite_customers VALUES(2,'b@example.com','has orders');
INSERT INTO suite_customers VALUES(3,'c@example.com',NULL);
CREATE TABLE suite_orders (id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES suite_customers (id) ON DELETE CASCADE, total REAL CHECK (total >= 0), placed_at TEXT);
INSERT INTO suite_orders VALUES(1,1,10.5,'2026-01-02');
INSERT INTO suite_orders VALUES(2,2,200.0,'2026-01-03');
CREATE TABLE suite_nokey (a INT, b TEXT);
INSERT INTO suite_nokey VALUES(1,'order;small');
INSERT INTO suite_nokey VALUES(2,'order;big');
INSERT INTO suite_nokey VALUES(9,unistr('multi\u000aline; -- not a comment\u000a/* nor this */ END; BEGIN'));
CREATE TABLE IF NOT EXISTS "Weird ""Name"" Tbl" ("Spaced Col" TEXT, [ünï;cödé] INT, `back;tick` INT);
INSERT INTO "Weird ""Name"" Tbl" VALUES('x;y',1,2);
CREATE VIEW suite_view AS SELECT id, email FROM suite_customers WHERE note <> ';';
CREATE TRIGGER suite_trg AFTER INSERT ON suite_orders FOR EACH ROW
WHEN NEW.total > 0
BEGIN
  INSERT INTO suite_nokey VALUES (NEW.id, 'order;' || CASE WHEN NEW.total > 100 THEN 'big' ELSE 'small' END);
  UPDATE suite_customers SET note = 'has orders' WHERE id = NEW.customer_id;
END;
CREATE TRIGGER suite_trg3 BEFORE UPDATE ON suite_nokey BEGIN
  SELECT CASE WHEN NEW.a < 0 THEN RAISE(ABORT, 'negative; no') END;
END;
CREATE INDEX suite_orders_cust_placed ON suite_orders (customer_id, placed_at);
COMMIT;

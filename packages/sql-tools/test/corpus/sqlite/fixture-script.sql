CREATE TABLE ft_customers (id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, note TEXT);
CREATE TABLE ft_orders (id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES ft_customers (id) ON DELETE CASCADE, total REAL CHECK (total >= 0), placed_at TEXT);
CREATE INDEX ft_orders_cust_placed ON ft_orders (customer_id, placed_at);
CREATE TABLE ft_nokey (a INT, b TEXT);
CREATE TABLE "Weird ""Name"" Tbl" ("Spaced Col" TEXT, [ünï;cödé] INT, `back;tick` INT);
CREATE VIEW ft_view AS SELECT id, email FROM ft_customers WHERE note <> ';';
CREATE TRIGGER ft_trg AFTER INSERT ON ft_orders FOR EACH ROW
WHEN NEW.total > 0
BEGIN
  INSERT INTO ft_nokey VALUES (NEW.id, 'order;' || CASE WHEN NEW.total > 100 THEN 'big' ELSE 'small' END);
  UPDATE ft_customers SET note = 'has orders' WHERE id = NEW.customer_id;
END;
CREATE TEMP TRIGGER ft_trg2 BEFORE DELETE ON ft_customers BEGIN SELECT RAISE(ABORT, 'no; deleting'); END;
INSERT INTO ft_customers VALUES (1, 'a@example.com', 'it''s; fine'), (2, 'b@example.com', 'multi
line; -- not a comment
/* nor this */'), (3, 'c@example.com', NULL);
INSERT INTO ft_orders (customer_id, total, placed_at) VALUES (1, 10.5, '2026-01-02'), (2, 200, '2026-01-03');
INSERT INTO "Weird ""Name"" Tbl" VALUES ('x;y', 1, 2);
INSERT INTO ft_nokey VALUES (9, 'multi
line; -- not a comment
/* nor this */ END; BEGIN');
CREATE TRIGGER ft_trg3 BEFORE UPDATE ON ft_nokey BEGIN
  SELECT CASE WHEN NEW.a < 0 THEN RAISE(ABORT, 'negative; no') END;
END;

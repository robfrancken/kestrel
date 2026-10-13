CREATE TABLE suite_customers (
  id int PRIMARY KEY,
  email varchar(100) UNIQUE NOT NULL COMMENT 'E-mail; -- not a comment',
  note text,
  mood ENUM('sad', 'ok', 'happy') DEFAULT 'ok'
) COMMENT='Customers; with ''quotes'' and \\ backslash';
CREATE TABLE suite_orders (
  id int AUTO_INCREMENT PRIMARY KEY,
  customer_id int NOT NULL,
  total decimal(10, 2) CHECK (total >= 0),
  placed_at datetime DEFAULT '2026-01-02 03:04:05',
  KEY suite_orders_cust_placed (customer_id, placed_at),
  CONSTRAINT suite_orders_fk FOREIGN KEY (customer_id) REFERENCES suite_customers (id) ON DELETE CASCADE
);
CREATE TABLE suite_nokey (a int, b text);
CREATE TABLE `Weird "Name" Tbl` (`Spaced Col` text, `ünï;cödé` int);
CREATE VIEW suite_view AS SELECT id, email FROM suite_customers WHERE note <> ';';
DELIMITER //
CREATE FUNCTION suite_fn(x int) RETURNS int DETERMINISTIC
BEGIN
  -- a comment; inside the body
  IF x > 0 THEN
    RETURN x * 2;
  END IF;
  RETURN 0;
END//
CREATE PROCEDURE suite_proc(n int)
BEGIN
  INSERT INTO suite_nokey VALUES (n, 'x;y');
  SELECT 'end//not' AS s;
END//
CREATE TRIGGER suite_trg BEFORE INSERT ON suite_orders FOR EACH ROW
BEGIN
  SET NEW.total = coalesce(NEW.total, 0);
END//
DELIMITER ;
INSERT INTO suite_customers VALUES (1, 'a@example.com', 'tab\there; and a \\ backslash and \' quote', 'happy'), (2, 'b@example.com', "it's; fine", 'sad'), (3, 'c@example.com', NULL, 'ok');
INSERT INTO suite_orders (customer_id, total) VALUES (1, 10.5), (2, 20), (3, 0);
INSERT INTO suite_nokey VALUES (5, 'multi\nline;\n/* not a comment */ -- nor this\n#nor this');
INSERT INTO `Weird "Name" Tbl` VALUES ('x;y', 1);

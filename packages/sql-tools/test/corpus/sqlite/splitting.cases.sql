-- Splitting and statementAt (sqlite): quoting, comments and CREATE TRIGGER … BEGIN … END bodies.
-- @case: trigger body
CREATE TRIGGER t AFTER INSERT ON a BEGIN INSERT INTO b VALUES (1); DELETE FROM c WHERE id = NEW.id; END; SELECT 1
-- @case: temp trigger with IF NOT EXISTS
CREATE TEMP TRIGGER IF NOT EXISTS t BEFORE DELETE ON a BEGIN SELECT RAISE(ABORT, 'no'); END;
SELECT 1
-- @case: trigger body with CASE … END
CREATE TRIGGER t AFTER UPDATE ON a BEGIN
  UPDATE b SET v = CASE WHEN NEW.x > 0 THEN 'pos;' ELSE 'neg' END;
  SELECT CASE NEW.y WHEN 1 THEN RAISE(IGNORE) END;
END;
SELECT 2
-- @case: CASE in the WHEN clause before BEGIN
CREATE TRIGGER t BEFORE UPDATE ON a WHEN CASE WHEN NEW.x THEN 1 END BEGIN SELECT 1; END; SELECT 2
-- @case: END inside a string in a trigger body
CREATE TRIGGER t AFTER INSERT ON a BEGIN INSERT INTO log VALUES ('END; BEGIN'); END; SELECT 2
-- @case: lower-case trigger
create temporary trigger t after insert on a begin select 1; end; select 2
-- @case: BEGIN as a transaction
BEGIN; INSERT INTO t VALUES (1); COMMIT;
-- @case: BEGIN TRANSACTION and END TRANSACTION
BEGIN IMMEDIATE TRANSACTION; SELECT 1; END TRANSACTION
-- @case: double dash without a space is a comment
SELECT 1 --x;
; SELECT 2
-- @case: backslash is literal in strings
SELECT 'a\'; SELECT 2
-- @case: block comments do not nest
SELECT /* a /* b */ 1; SELECT 2
-- @case: backtick and bracket identifiers
SELECT `a;b`, [c;d] FROM t; SELECT 2
-- @case: doubled quotes
SELECT 'it''s;', "a"";b"; SELECT 2
-- @case: dollar signs are not quotes
SELECT $a; SELECT $$

-- Splitting cases (cockroachdb, WP 5.6 PR 2).
-- @case: bytes literal ends after an escaped quote
SELECT b'\''; DELETE FROM t; --'
-- @case: bit strings and hex bytes take no escapes
SELECT B'1', x'1f\'; SELECT 2
-- @case: a semicolon ends a statement inside a statement source
SELECT * FROM [SHOW TABLES; SELECT 1]

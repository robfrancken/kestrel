-- Statement ends hidden in quoted identifiers, strings and comments (duckdb).
-- @case: semicolon in a quoted identifier
SELECT 1 AS "a;b"; SELECT 2
-- @case: doubled quote in a quoted identifier
SELECT 1 AS "a"";b"; SELECT 2
-- @case: doubled quote in a string
SELECT 'it''s; fine'; SELECT 2
-- @case: a hash is not a comment
SELECT 1 # 2; SELECT 3
-- @case: semicolon in a line comment
SELECT 1 -- a; comment
; SELECT 2

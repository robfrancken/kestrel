-- Statement ends hidden in strings, quoted identifiers and comments (postgres).
-- @case: semicolon in a string
SELECT ';' AS a; SELECT 2
-- @case: doubled quote and semicolon in a string
SELECT 'it''s; fine'; SELECT 2
-- @case: semicolon in a quoted identifier
SELECT 1 AS "a;b"; SELECT 2
-- @case: semicolon in a line comment
SELECT 1 -- a; comment
; SELECT 2
-- @case: semicolon in a block comment
SELECT /* a; b */ 1; SELECT 2
-- @case: escaped quote in an E string
SELECT E'a\';b'; SELECT 2
-- @case: semicolon in a $$ body
CREATE FUNCTION f() RETURNS int AS $$ SELECT 1; $$ LANGUAGE sql; SELECT 2
-- @case: semicolon in a tagged dollar quote
SELECT $body$ ; $body$; SELECT 2
-- @case: unterminated string runs to the end
SELECT 'abc; SELECT 2

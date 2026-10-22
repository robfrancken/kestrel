-- Splitting (duckdb), checked against DuckDB 1.5's own parser: dollar quotes (plain and tagged), E'' strings,
-- nested comments; no COPY data lines, no BEGIN ATOMIC bodies, no psql meta-commands, and a semicolon inside
-- parentheses ends the statement (DuckDB reads it as a syntax error, so each piece is classified on its own).
-- @case: semicolon in a dollar-quoted string
SELECT $$a;b$$; SELECT 2
-- @case: semicolon in a tagged dollar-quoted string
SELECT $t$a;b$t$; SELECT 2
-- @case: escaped quote and semicolon in an E string
SELECT E'a\';b'; SELECT 2
-- @case: a backslash doesn't escape in a plain string
SELECT 'a\'; SELECT 1
-- @case: nested block comment
SELECT 1 /* a /* b */ ; c */; SELECT 2
-- @case: COPY FROM STDIN has no data lines
COPY t FROM STDIN;
1	2
-- @case: a semicolon inside parentheses ends the statement
SELECT (1; DROP TABLE t)
-- @case: no psql meta-commands
\connect other
-- @case: FROM-first statements
FROM t; FROM u SELECT a
-- @case: a no-break space and an em space separate words
SELECT 1; SELECT　2

-- Statement ends hidden in strings, quoted identifiers and comments (mysql).
-- @case: backslash-escaped quote in a string
SELECT 'a\';b'; SELECT 2
-- @case: semicolon in backticks
SELECT `a;b` FROM t; SELECT 2
-- @case: semicolon in a hash comment
SELECT 1 # a; comment
; SELECT 2
-- @case: semicolon in a double-quoted string
SELECT "a;b"; SELECT 2

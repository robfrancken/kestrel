-- Statement ends hidden in strings, quoted identifiers and comments (sqlite).
-- @case: semicolon in a bracket identifier
SELECT [a;b] FROM t; SELECT 2
-- @case: a doubled ] inside a bracket name hides no string
SELECT [a]]'] FROM t; DROP TABLE t; SELECT 'x'
-- @case: a doubled ] inside a bracket name hides no comment
SELECT [a]]--] FROM t; DROP TABLE t
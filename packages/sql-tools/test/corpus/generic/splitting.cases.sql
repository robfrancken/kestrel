-- Splitting and statementAt (generic SQL): standard quoting and comments only.
-- @case: statements and ranges
SELECT 1;  SELECT 2;
-- @case: semicolon in a string
SELECT 'a;b''c'; SELECT 2
-- @case: semicolon in a quoted identifier
SELECT "a;b" FROM t; SELECT 2
-- @case: semicolon in comments
SELECT 1 -- a; b
/* c; d */ ; SELECT 2
-- @case: backslash is literal in strings
SELECT 'a\'; SELECT 2
-- @case: dollar signs are not quotes
SELECT $$;$$
-- @case: BEGIN is not a block
BEGIN; SELECT 1; COMMIT
-- @case: CRLF line endings
-- @case: unterminated quoted identifier runs to the end
SELECT "a; SELECT 2

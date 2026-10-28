-- Splitting cases (redshift, WP 5.6 PR 2).
-- @case: escaped quote
SELECT 'it\'s'; SELECT 2
-- @case: E is a word
SELECT E'\''; SELECT 2
-- @case: hex string ends at its first quote
SELECT X'1f\'; SELECT 2
-- @case: procedure body
CREATE PROCEDURE p() AS $$
BEGIN
  DELETE FROM t WHERE x = '\';
END;
$$ LANGUAGE plpgsql;
CALL p()

-- Splitting and statementAt (sqlserver, WP 5.3): batches end at GO lines only; a `;` ends a T-SQL statement, never a
-- batch. Brackets and double quotes delimit names, and block comments nest.
-- @case: variables and no GO
DECLARE @id int = 2; SELECT * FROM t WHERE id = @id;
-- @case: two batches
CREATE TABLE t (a int)
GO
INSERT INTO t VALUES (1)
SELECT * FROM t
-- @case: GO in lower case with a comment after it
SELECT 1
go -- the end of the first batch
SELECT 2
-- @case: GO inside a string
PRINT 'one
GO
two'
-- @case: GO inside a bracketed name
SELECT 1 AS [a
GO
b]
-- @case: GO inside nested block comments
SELECT 1 /* outer /* inner */
GO
*/
-- @case: GO after code on its line
SELECT 1 GO
-- @case: GO with a count
SELECT 1
GO 3
SELECT 2
-- @case: a routine body with semicolons
CREATE PROCEDURE p AS
BEGIN
  SET NOCOUNT ON;
  SELECT 1;
END
GO
EXEC p
-- @case: brackets hold a closing bracket
SELECT [a]]b] FROM [t]; SELECT 2
-- @case: a hash is a name, not a comment
SELECT * FROM #t
GO
SELECT * FROM ##t

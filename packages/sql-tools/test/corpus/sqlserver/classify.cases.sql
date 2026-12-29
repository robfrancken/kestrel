-- Classifier cases (sqlserver, WP 5.3 §2.12): a batch holds statements without semicolons, each found and
-- classified; a reserved word that fits no statement, and a side-effect call anywhere, make the batch unknown.
-- @case: select
SELECT * FROM t
-- @case: select into a table
SELECT a INTO t2 FROM t
-- @case: select into a temporary table
SELECT a INTO #t FROM t
-- @case: select into a variable
SELECT @a = a FROM t
-- @case: a table hint
SELECT * FROM t WITH (NOLOCK)
-- @case: top with ties
SELECT TOP 5 WITH TIES a FROM t ORDER BY a
-- @case: group by with rollup
SELECT a, COUNT(*) FROM t GROUP BY a WITH ROLLUP
-- @case: offset and fetch
SELECT a FROM t ORDER BY a OFFSET 0 ROWS FETCH NEXT 5 ROWS ONLY
-- @case: case with else and end
SELECT CASE WHEN a = 1 THEN 'x' ELSE 'y' END FROM t
-- @case: union all and except
SELECT 1 UNION ALL SELECT 2 EXCEPT SELECT 3
-- @case: a query in parentheses
(SELECT 1) UNION (SELECT 2)
-- @case: a common table expression
WITH c AS (SELECT 1 AS a) SELECT * FROM c
-- @case: a common table expression after a semicolon
;WITH c (a) AS (SELECT 1) SELECT * FROM c
-- @case: a temporal query
SELECT * FROM t FOR SYSTEM_TIME AS OF '2026-01-01'
-- @case: for xml
SELECT a FROM t FOR XML PATH('r'), ROOT('t')
-- @case: variables without semicolons
DECLARE @id int = 2 SELECT * FROM t WHERE id = @id
-- @case: variables with semicolons
DECLARE @id int = 2; SELECT * FROM t WHERE id = @id;
-- @case: a table variable
DECLARE @t TABLE (a int PRIMARY KEY)
-- @case: a cursor
DECLARE c CURSOR FOR SELECT a FROM t FOR UPDATE OF a
OPEN c
FETCH NEXT FROM c INTO @a
CLOSE c
DEALLOCATE c
-- @case: fetch without into
FETCH NEXT FROM c
-- @case: set a variable
SET @x = (SELECT COUNT(*) FROM t)
-- @case: a cursor variable
SET @c = CURSOR FOR SELECT a FROM t
-- @case: print, raiserror and throw
PRINT 'x'
RAISERROR ('x', 16, 1) WITH NOWAIT
THROW 50000, 'x', 1
-- @case: control flow
IF 1 = 1 PRINT 'x' ELSE PRINT 'y'
WHILE @i < 10 BEGIN SET @i = @i + 1 IF @i = 5 BREAK ELSE CONTINUE END
GOTO done
done:
RETURN
-- @case: a block
BEGIN SELECT 1 END
-- @case: try and catch
BEGIN TRY SELECT 1 END TRY BEGIN CATCH SELECT 2 END CATCH
-- @case: waitfor delay
WAITFOR DELAY '00:00:01'
-- @case: waitfor time
WAITFOR TIME '22:00'
-- @case: readtext
READTEXT t.c @p 0 10
-- @case: sp_help
EXEC sp_help 't'
-- @case: sp_help in sys
EXEC sys.sp_help
-- @case: sp_who2 in master
EXEC master..sp_who2
-- @case: sp_who in master.sys
EXECUTE master.sys.sp_who
-- @case: bracketed procedure names
EXEC [sys].[sp_columns] 't'
-- @case: a procedure called by name
sp_who2
-- @case: a return value
EXEC @rc = sp_helptext 'v'
-- @case: sp_spaceused with one argument
EXEC sp_spaceused 't'
-- @case: dbcc show_statistics
DBCC SHOW_STATISTICS ('t', 'i') WITH STAT_HEADER
-- @case: dbcc useroptions
DBCC USEROPTIONS
-- @case: dbcc sqlperf logspace
DBCC SQLPERF(LOGSPACE)
-- @case: dbcc inputbuffer
DBCC INPUTBUFFER (52) WITH NO_INFOMSGS
-- @case: dbcc opentran
DBCC OPENTRAN
-- @case: explain
EXPLAIN DELETE FROM t
-- @case: set nocount
SET NOCOUNT ON
-- @case: set an isolation level
SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED
-- @case: set identity_insert
SET IDENTITY_INSERT t ON
-- @case: set showplan_xml
SET SHOWPLAN_XML ON
-- @case: use
USE db
-- @case: execute as
EXECUTE AS USER = 'u'
-- @case: revert
REVERT
-- @case: setuser
SETUSER 'u'
-- @case: a setting and a read
SET NOCOUNT ON SELECT 1
-- @case: begin tran
BEGIN TRAN
-- @case: begin transaction with a name
BEGIN TRANSACTION t1
-- @case: begin distributed transaction
BEGIN DISTRIBUTED TRANSACTION
-- @case: a bare begin
BEGIN
-- @case: a bare begin with a semicolon
BEGIN;
-- @case: commit and rollback
COMMIT TRAN
ROLLBACK TRANSACTION
-- @case: save transaction
SAVE TRANSACTION s
-- @case: a transaction around a write
BEGIN TRAN; UPDATE t SET a = 1 WHERE id = 1; COMMIT
-- @case: insert values
INSERT INTO t (a) VALUES (1)
-- @case: insert select
INSERT INTO t SELECT * FROM u
-- @case: insert default values
INSERT INTO t DEFAULT VALUES
-- @case: insert exec
INSERT INTO t EXEC p
-- @case: insert output
INSERT INTO t OUTPUT inserted.id VALUES (1)
-- @case: delete output into
DELETE FROM t OUTPUT deleted.a INTO @t WHERE id = 1
-- @case: insert into a table variable
INSERT INTO @t VALUES (1)
-- @case: insert into a temporary table
INSERT INTO #t VALUES (1)
-- @case: update without where
UPDATE t SET a = 1
-- @case: delete without where
DELETE FROM t
-- @case: update from a join
UPDATE t SET a = 1 FROM t JOIN u ON t.id = u.id WHERE u.b = 2
-- @case: update with a hint and an option
UPDATE t WITH (ROWLOCK) SET a = 1 WHERE id = 1 OPTION (MAXDOP 1)
-- @case: an option after a trivial where
DELETE FROM t WHERE 1 = 1 OPTION (MAXDOP 1)
-- @case: merge
MERGE t USING u ON t.id = u.id
WHEN MATCHED THEN UPDATE SET a = u.a
WHEN NOT MATCHED THEN INSERT (id, a) VALUES (u.id, u.a)
WHEN NOT MATCHED BY SOURCE THEN DELETE
OUTPUT $action;
-- @case: update statistics
UPDATE STATISTICS t
-- @case: writetext
WRITETEXT t.c @p 'x'
-- @case: updatetext
UPDATETEXT t.c @p 0 NULL 'x'
-- @case: bulk insert
BULK INSERT t FROM 'x' WITH (FIELDTERMINATOR = ',')
-- @case: receive
RECEIVE TOP (1) * FROM q
-- @case: waitfor receive
WAITFOR (RECEIVE TOP (1) * FROM q), TIMEOUT 1000
-- @case: send
SEND ON CONVERSATION @h MESSAGE TYPE m ('x')
-- @case: begin dialog
BEGIN DIALOG @h FROM SERVICE s TO SERVICE 't' ON CONTRACT c
-- @case: begin conversation timer
BEGIN CONVERSATION TIMER (@h) TIMEOUT = 60
-- @case: end conversation
END CONVERSATION @h WITH CLEANUP
-- @case: move conversation
MOVE CONVERSATION @h TO @g
-- @case: get conversation group
GET CONVERSATION GROUP @g FROM q
-- @case: create table
CREATE TABLE t (a int)
-- @case: alter table add
ALTER TABLE t ADD c int
-- @case: alter column
ALTER TABLE t ALTER COLUMN a bigint
-- @case: alter table with check
ALTER TABLE t WITH CHECK ADD CONSTRAINT k CHECK (a > 0)
-- @case: alter table drop column
ALTER TABLE t DROP COLUMN a
-- @case: drop table
DROP TABLE t
-- @case: drop table if exists
DROP TABLE IF EXISTS t
-- @case: truncate table
TRUNCATE TABLE t
-- @case: grant with grant option
GRANT SELECT, INSERT ON t TO u WITH GRANT OPTION
-- @case: grant execute on a schema
GRANT EXECUTE ON SCHEMA::dbo TO u
-- @case: deny
DENY DELETE ON t TO u
-- @case: revoke grant option
REVOKE GRANT OPTION FOR UPDATE ON t FROM u CASCADE
-- @case: enable trigger
ENABLE TRIGGER tr ON t
-- @case: disable trigger
DISABLE TRIGGER ALL ON DATABASE
-- @case: create sequence
CREATE SEQUENCE s START WITH 1 INCREMENT BY 1
-- @case: add signature
ADD SIGNATURE TO p BY CERTIFICATE c
-- @case: restore
RESTORE DATABASE d FROM DISK = 'x'
-- @case: sp_rename
EXEC sys.sp_rename N'a', N'b'
-- @case: a procedure body
CREATE PROCEDURE p AS DELETE FROM t
-- @case: a procedure body with semicolons
CREATE OR ALTER PROCEDURE p AS
BEGIN
  SET NOCOUNT ON;
  DELETE FROM t;
END
-- @case: a function body
ALTER FUNCTION f() RETURNS int AS BEGIN RETURN 1 END
-- @case: a trigger body
CREATE TRIGGER tr ON t AFTER INSERT AS DELETE FROM u
-- @case: a view
CREATE VIEW v WITH SCHEMABINDING AS SELECT a FROM dbo.t
-- @case: raiserror with log
RAISERROR ('x', 16, 1) WITH LOG
-- @case: backup
BACKUP DATABASE d TO DISK = 'x'
-- @case: dbcc checkdb
DBCC CHECKDB
-- @case: dbcc sqlperf clear
DBCC SQLPERF('sys.dm_os_wait_stats', CLEAR)
-- @case: kill
KILL 52
-- @case: shutdown
SHUTDOWN WITH NOWAIT
-- @case: reconfigure
RECONFIGURE
-- @case: checkpoint
CHECKPOINT
-- @case: sp_spaceused with two arguments
EXEC sp_spaceused 't', 'true'
-- @case: sp_spaceused by name
EXEC sp_spaceused @objname = 't'
-- @case: a user's own sp_help
EXEC dbo.sp_help
-- @case: a user procedure
EXEC p
-- @case: xp_cmdshell
EXEC xp_cmdshell 'dir'
-- @case: sp_configure
EXEC sp_configure 'show advanced options', 1
-- @case: dynamic sql
EXEC ('DELETE FROM t')
-- @case: dynamic sql in a variable
EXEC (@sql)
-- @case: sp_executesql
EXEC sp_executesql N'SELECT 1'
-- @case: a procedure named by a variable
EXEC @proc
-- @case: next value for
SELECT NEXT VALUE FOR s
-- @case: openrowset
SELECT * FROM OPENROWSET(BULK 'x', SINGLE_CLOB) AS a
-- @case: openquery inside if
IF EXISTS (SELECT 1 FROM OPENQUERY(srv, 'UPDATE t SET a = 1')) PRINT 'x'
-- @case: next value for in set
SET @x = NEXT VALUE FOR s
-- @case: next value for in declare
DECLARE @x int = NEXT VALUE FOR s
-- @case: opendatasource in an insert
INSERT INTO t SELECT * FROM OPENDATASOURCE('x', 'y').db.dbo.t
-- @case: a side effect in a procedure body
CREATE PROCEDURE p AS SELECT NEXT VALUE FOR s
-- @case: a delete after a select
SELECT 1 DELETE FROM t
-- @case: a drop behind if
IF 1 = 1 DROP TABLE t
-- @case: a delete after a common table expression
WITH c AS (SELECT 1 a) DELETE FROM t
-- @case: dynamic sql without a space
EXEC('DELETE FROM t')
-- @case: xp_cmdshell after sp_who2
sp_who2; xp_cmdshell 'dir'
-- @case: an update after a select
SELECT 1
UPDATE t SET a = 1 WHERE id = 1
-- @case: then outside a merge continues nothing
SELECT CASE WHEN 1 = 1 THEN 1 END THEN DELETE FROM t
-- @case: a second set starts a statement
UPDATE t SET a = 1 WHERE id = 1 SET NOCOUNT ON
-- @case: a label hides nothing
x: DELETE FROM t
-- @case: explain analyze is a name, not the plan-only form
EXPLAIN ANALYZE SELECT 1 DELETE FROM t
-- @case: a reserved word that starts nothing
SELECT 1 DUMP DATABASE d TO DISK = 'x'
-- @case: a reserved word outside its statement
PRINT 'x' FROM t
-- @case: writetext after a select
SELECT 1 WRITETEXT t.c @p 'x'
-- @case: a statement that starts with a literal
SELECT 1; 2
-- @case: a bracketed procedure called by name
[sp_who2]
-- @case: xmlnamespaces inside a batch
SELECT 1 WITH XMLNAMESPACES ('u' AS ns) SELECT 2
-- @case: a common table expression with columns inside a batch
SELECT 1 WITH c (a) AS (SELECT 1) SELECT * FROM c
-- @case: a waitfor the rules don't know
WAITFOR x
-- @case: an end the rules don't know
END DIALOG
-- @case: an add the rules don't know
ADD SENSITIVITY CLASSIFICATION TO t.c WITH (LABEL = 'x')
-- @case: add countersignature
ADD COUNTERSIGNATURE TO p BY CERTIFICATE c
-- @case: a begin the rules don't know
BEGIN ATOMIC
-- @case: dbcc with an unclosed parenthesis
DBCC SQLPERF(LOGSPACE
-- @case: an option that hides nothing
SELECT 1 WITH DELETE FROM t
-- @case: an explain label after a statement hides nothing
SELECT 1; EXPLAIN: EXECUTE xp_cmdshell 'whoami'
-- @case: an explain label on its own line hides nothing
SELECT 1;
EXPLAIN:
UPDATE t SET a = 1
-- @case: an explain after a semicolon is a name
SELECT 1; EXPLAIN SELECT 2
-- @case: an explain after a query is its alias
SELECT 1 EXPLAIN SELECT 2
-- @case: an explain label first is a name
EXPLAIN: DELETE FROM t
-- @case: an explain before a table hint is a name
SELECT 1; EXPLAIN WITH (NOLOCK) DELETE FROM t
-- @case: an empty binary glued to update
SELECT 0xUPDATE t SET a = 1
-- @case: an empty binary glued to shutdown
PRINT 0xSHUTDOWN
-- @case: an empty binary glued to kill
PRINT 0xKILL 55
-- @case: an empty binary glued to grant
SELECT 0xGRANT CONTROL TO u
-- @case: a float without exponent digits glued to exec
SELECT 1eEXEC xp_cmdshell 'dir'
-- @case: a float without exponent digits glued to delete
SELECT 1eDELETE FROM t
-- @case: a money sign glued to update
SELECT $UPDATE t SET a = 1
-- @case: a number glued to a name
SELECT 1abc
-- @case: an empty binary, a bare exponent and a bare money sign
SELECT 0x, 1e, $, 0x1F, 1e5, $1.50
-- @case: the pseudo-columns
SELECT $IDENTITY, $ROWGUID, $PARTITION.pf(1) FROM t
-- @case: a long s isn't an s
ſelect 1
-- @case: a long s in a procedure name
EXEC ſp_who
-- @case: a dotless i in a procedure name
sp_helpındex 't'
-- @case: a doubled ] inside a bracket name hides no string
SELECT [a]]'] FROM t; DROP TABLE t; SELECT 'x'
-- @case: a doubled ] inside a bracket name hides no comment
SELECT [a]]--] FROM t; DROP TABLE t
-- @case: a trigger that runs as its owner
CREATE TRIGGER tr ON t WITH EXECUTE AS OWNER AFTER DELETE AS UPDATE u SET a = 1
-- @case: a trigger body that selects
CREATE OR ALTER TRIGGER tr ON t AFTER INSERT AS SELECT 1
-- @case: altering a trigger body
ALTER TRIGGER tr ON t AFTER INSERT AS SET NOCOUNT ON; DELETE FROM u WHERE id = 1

-- Classifier cases (generic).
-- @case: SELECT 1
SELECT 1
-- @case: INSERT INTO t VALUES (1)
INSERT INTO t VALUES (1)
-- @case: DELETE FROM t
DELETE FROM t
-- @case: UPDATE t SET a = 1 WHERE 1 = 1
UPDATE t SET a = 1 WHERE 1 = 1
-- @case: MERGE INTO t USING s ON t.id = s.id WHEN NOT MATCHED THEN INSERT VALUES (s.id)
MERGE INTO t USING s ON t.id = s.id WHEN NOT MATCHED THEN INSERT VALUES (s.id)
-- @case: SELECT * INTO t2 FROM t
SELECT * INTO t2 FROM t
-- @case: DROP TABLE t
DROP TABLE t
-- @case: CALL p()
CALL p()
-- @case: UPSERT INTO t VALUES (1)
UPSERT INTO t VALUES (1)

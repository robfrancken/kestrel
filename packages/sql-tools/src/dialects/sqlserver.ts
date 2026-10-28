import { transactsql } from 'sql-formatter';

import type { DialectRules, ImplicitStatements, Procedure } from './index';
import { rules as generic } from './generic';

// SQL Server and Azure SQL (WP 5.3): T-SQL's names, quotes and comments, scripts split into batches at GO lines, as
// SQL Server's own tools send them, and the grammar that finds the statements inside a batch without semicolons.

const words = (text: string): ReadonlySet<string> => new Set(text.split(/\s+/).filter(Boolean));

/** The words that start a T-SQL statement (§2.12). */
export const TSQL_STATEMENT_STARTS = words(`
  SELECT INSERT UPDATE DELETE MERGE WITH DECLARE SET IF ELSE WHILE BEGIN END EXEC EXECUTE PRINT RAISERROR THROW
  RETURN BREAK CONTINUE GOTO WAITFOR CREATE ALTER DROP TRUNCATE GRANT DENY REVOKE USE BACKUP RESTORE DBCC KILL
  SHUTDOWN RECONFIGURE CHECKPOINT BULK OPEN FETCH CLOSE DEALLOCATE COMMIT ROLLBACK SAVE REVERT RECEIVE SEND ENABLE
  DISABLE MOVE GET WRITETEXT UPDATETEXT READTEXT SETUSER ADD`);

/** T-SQL's reserved keywords (SQL Server 2022). */
export const TSQL_RESERVED = words(`
  ADD ALL ALTER AND ANY AS ASC AUTHORIZATION BACKUP BEGIN BETWEEN BREAK BROWSE BULK BY CASCADE CASE CHECK CHECKPOINT
  CLOSE CLUSTERED COALESCE COLLATE COLUMN COMMIT COMPUTE CONSTRAINT CONTAINS CONTAINSTABLE CONTINUE CONVERT CREATE
  CROSS CURRENT CURRENT_DATE CURRENT_TIME CURRENT_TIMESTAMP CURRENT_USER CURSOR DATABASE DBCC DEALLOCATE DECLARE
  DEFAULT DELETE DENY DESC DISK DISTINCT DISTRIBUTED DOUBLE DROP DUMP ELSE END ERRLVL ESCAPE EXCEPT EXEC EXECUTE
  EXISTS EXIT EXTERNAL FETCH FILE FILLFACTOR FOR FOREIGN FREETEXT FREETEXTTABLE FROM FULL FUNCTION GOTO GRANT GROUP
  HAVING HOLDLOCK IDENTITY IDENTITY_INSERT IDENTITYCOL IF IN INDEX INNER INSERT INTERSECT INTO IS JOIN KEY KILL LEFT
  LIKE LINENO LOAD MERGE NATIONAL NOCHECK NONCLUSTERED NOT NULL NULLIF OF OFF OFFSETS ON OPEN OPENDATASOURCE
  OPENQUERY OPENROWSET OPENXML OPTION OR ORDER OUTER OVER PERCENT PIVOT PLAN PRECISION PRIMARY PRINT PROC PROCEDURE
  PUBLIC RAISERROR READ READTEXT RECONFIGURE REFERENCES REPLICATION RESTORE RESTRICT RETURN REVERT REVOKE RIGHT
  ROLLBACK ROWCOUNT ROWGUIDCOL RULE SAVE SCHEMA SECURITYAUDIT SELECT SEMANTICKEYPHRASETABLE
  SEMANTICSIMILARITYDETAILSTABLE SEMANTICSIMILARITYTABLE SESSION_USER SET SETUSER SHUTDOWN SOME STATISTICS
  SYSTEM_USER TABLE TABLESAMPLE TEXTSIZE THEN TO TOP TRAN TRANSACTION TRIGGER TRUNCATE TRY_CONVERT TSEQUAL UNION
  UNIQUE UNPIVOT UPDATE UPDATETEXT USE USER VALUES VARYING VIEW WAITFOR WHEN WHERE WHILE WITH WITHIN WRITETEXT`);

/** Reserved words an expression may hold, in any statement (ELSE and END only inside CASE, a continuation rule). */
const EXPRESSION = `ALL AND ANY AS ASC BETWEEN CASE COALESCE COLLATE CONVERT CURRENT_DATE CURRENT_TIME CURRENT_TIMESTAMP
  CURRENT_USER DESC DISTINCT ESCAPE EXISTS FOR GROUP IDENTITYCOL IN IS LEFT LIKE NOT NULL NULLIF OR OVER RIGHT
  ROWGUIDCOL SESSION_USER SOME SYSTEM_USER THEN TRY_CONVERT USER WHEN WITHIN`;
/** …and a query: SELECT's clauses, joins, hints, table sources and cursor options. */
const QUERY = `${EXPRESSION} BROWSE BY CONTAINS CONTAINSTABLE CROSS EXCEPT FREETEXT FREETEXTTABLE FROM FULL HAVING
  HOLDLOCK IDENTITY INNER INTERSECT INTO JOIN OF ON OPENDATASOURCE OPENQUERY OPENROWSET OPENXML OPTION ORDER OUTER
  PERCENT PIVOT READ TABLESAMPLE TO TOP UNION UNPIVOT WHERE`;

/**
 * The reserved words each statement takes at its top level, by the word whose rules it follows (its first word, a
 * WITH's main statement, or EXEC for a procedure called by name). A reserved word outside its statement's set starts
 * a statement of its own, which classifies as unknown. Statements that change structure, run maintenance or reach
 * other services aren't listed: they take any reserved word, since what they hide can't make them less than ddl,
 * write or unknown, and DBCC's reads are matched whole.
 */
export const TSQL_CLAUSE_WORDS: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  Object.entries({
    SELECT: QUERY,
    WITH: EXPRESSION,
    INSERT: `${QUERY} VALUES DEFAULT`,
    UPDATE: `${QUERY} CURRENT DEFAULT STATISTICS`,
    DELETE: `${QUERY} CURRENT`,
    MERGE: `${QUERY} VALUES DEFAULT`,
    DECLARE: `${QUERY} CURSOR TABLE DEFAULT NATIONAL VARYING DOUBLE PRECISION`,
    SET: `${QUERY} CURSOR ON OFF TRAN TRANSACTION ROWCOUNT TEXTSIZE STATISTICS IDENTITY_INSERT`,
    IF: EXPRESSION,
    ELSE: EXPRESSION,
    WHILE: EXPRESSION,
    BEGIN: `${EXPRESSION} TRAN TRANSACTION DISTRIBUTED FROM TO ON OFF`,
    END: EXPRESSION,
    PRINT: EXPRESSION,
    RAISERROR: EXPRESSION,
    THROW: EXPRESSION,
    RETURN: EXPRESSION,
    BREAK: EXPRESSION,
    CONTINUE: EXPRESSION,
    GOTO: EXPRESSION,
    WAITFOR: EXPRESSION,
    OPEN: `${EXPRESSION} FROM INTO KEY BY`,
    FETCH: `${EXPRESSION} FROM INTO KEY BY`,
    CLOSE: `${EXPRESSION} FROM INTO KEY BY`,
    DEALLOCATE: `${EXPRESSION} FROM INTO KEY BY`,
    COMMIT: `${EXPRESSION} TRAN TRANSACTION`,
    ROLLBACK: `${EXPRESSION} TRAN TRANSACTION`,
    SAVE: `${EXPRESSION} TRAN TRANSACTION`,
    USE: EXPRESSION,
    EXEC: `${EXPRESSION} DEFAULT`,
    EXECUTE: `${EXPRESSION} DEFAULT`,
    READTEXT: `${EXPRESSION} HOLDLOCK`,
    REVERT: EXPRESSION,
    SETUSER: EXPRESSION,
  }).map(([start, text]) => [start, words(text)]),
);

/**
 * System procedures by name, recognised unqualified or in `sys` (`master.sys.` and `master..` too): the ones that only
 * read, and the ones that only change a definition. Every other procedure is unknown.
 */
export const TSQL_PROCEDURES: ReadonlyMap<string, Procedure> = new Map([
  ...[
    'SP_HELP',
    'SP_HELPTEXT',
    'SP_HELPINDEX',
    'SP_HELPCONSTRAINT',
    'SP_HELPDB',
    'SP_COLUMNS',
    'SP_TABLES',
    'SP_PKEYS',
    'SP_FKEYS',
    'SP_STATISTICS',
    'SP_STORED_PROCEDURES',
    'SP_SPROC_COLUMNS',
    'SP_DATABASES',
    'SP_SERVER_INFO',
    'SP_WHO',
    'SP_WHO2',
    'SP_LOCK',
    'SP_DESCRIBE_FIRST_RESULT_SET',
    'SP_DESCRIBE_UNDECLARED_PARAMETERS',
  ].map((name): [string, Procedure] => [name, { kind: 'read' }]),
  // Its second argument, @updateusage, writes.
  ['SP_SPACEUSED', { kind: 'read', maxArguments: 1 }],
  ...['SP_RENAME', 'SP_ADDEXTENDEDPROPERTY', 'SP_UPDATEEXTENDEDPROPERTY', 'SP_DROPEXTENDEDPROPERTY'].map(
    (name): [string, Procedure] => [name, { kind: 'ddl' }],
  ),
]);

const grammar: ImplicitStatements = {
  starts: TSQL_STATEMENT_STARTS,
  reserved: TSQL_RESERVED,
  clauses: TSQL_CLAUSE_WORDS,
  procedures: TSQL_PROCEDURES,
};

export const rules: DialectRules = {
  ...generic,
  dialect: 'sqlserver',
  identifierQuote: '[',
  bracketIdentifiers: true,
  // QUOTED_IDENTIFIER is on, so "…" is a name.
  doubleQuotedStrings: false,
  nestedComments: true,
  // `@x` and `@@x` are variables, never the user's parameters.
  userVariables: true,
  hashIdentifiers: true,
  nationalStrings: true,
  moneyLiterals: true,
  numbersEndAtDigits: true,
  namedParameterPrefixes: ':',
  batchSeparator: true,
  semicolonEnds: false,
  // The driver refuses a batch over 64 MB (UTF-16), so a SQL file fails at the first such piece, not at its end.
  maxPieceBytes: 64 * 1024 * 1024,
  implicitStatements: grammar,
  // They read server files or run on linked servers; NEXT VALUE FOR counts too, in every dialect.
  sideEffectFunctions: new Set(['OPENROWSET', 'OPENDATASOURCE', 'OPENQUERY']),
  // The core picks the database, as for MySQL.
  startupRefusesUse: true,
  formatter: transactsql,
};

-- Splitting and statementAt (postgres): comments, quoting, dollar quotes, BEGIN ATOMIC, parentheses, COPY data, psql meta-commands.
-- @case: nested block comment
SELECT /* outer /* inner; */ still; */ 1; SELECT 2
-- @case: unterminated nested block comment runs to the end
SELECT 1 /* a /* b */ ; SELECT 2
-- @case: line comment without a space
SELECT 1 --x; still a comment
; SELECT 2
-- @case: hash is an operator, not a comment
SELECT 1 # 2; SELECT 2
-- @case: dollar quote containing another tag
SELECT $a$ $$;$$ $a$; SELECT 2
-- @case: dollar quote spanning lines
DO $$
BEGIN
  RAISE NOTICE 'one;';
END
$$; SELECT 2
-- @case: unterminated dollar quote runs to the end
SELECT $x$ abc; SELECT 2
-- @case: dollar signs inside an identifier are not a quote
SELECT a$$b; SELECT 2
-- @case: positional parameters are not dollar quotes
SELECT $1; SELECT $2
-- @case: tag may not start with a digit
SELECT $1$; SELECT 2
-- @case: E string ending in an escaped backslash
SELECT E'a\\'; SELECT 2
-- @case: lower-case e string
SELECT e'x\';y'; SELECT 2
-- @case: backslash is literal in a standard string
SELECT 'a\'; SELECT 2
-- @case: U& string
SELECT U&'d\0061t;a'; SELECT 2
-- @case: doubled quote in a quoted identifier
SELECT 1 AS "a"";b"; SELECT 2
-- @case: BEGIN ATOMIC body
CREATE FUNCTION f() RETURNS int LANGUAGE sql BEGIN ATOMIC SELECT 1; SELECT 2; END; SELECT 3
-- @case: BEGIN ATOMIC with CASE … END inside
CREATE PROCEDURE p(a int) LANGUAGE sql
BEGIN ATOMIC
  INSERT INTO t VALUES (CASE WHEN a > 0 THEN a ELSE 0 END);
  UPDATE t SET b = CASE a WHEN 1 THEN 'x;' END;
END;
SELECT 3
-- @case: begin atomic in lower case
create function f() returns int language sql begin atomic select 1; end; select 2
-- @case: BEGIN as a transaction
BEGIN; SELECT 1; COMMIT
-- @case: BEGIN with options
BEGIN ISOLATION LEVEL SERIALIZABLE; SELECT 1; END
-- @case: semicolons inside parentheses
CREATE RULE r AS ON DELETE TO t DO ALSO (INSERT INTO log VALUES (1); INSERT INTO log VALUES (2)); SELECT 3
-- @case: unbalanced closing parenthesis
SELECT 1); SELECT 2
-- @case: COPY FROM stdin data is skipped
COPY t (a, b) FROM stdin;
1	it's; fine
2	/* not a comment
\.
SELECT 2
-- @case: COPY FROM STDIN with options
COPY t FROM STDIN WITH (FORMAT csv);
a,"b;c"
\.
SELECT 2
-- @case: COPY data without an end marker runs to the end
COPY t FROM stdin;
1;2
'3
-- @case: COPY TO STDOUT has no data
COPY t TO STDOUT; SELECT 2
-- @case: COPY FROM a file has no data
COPY t FROM '/tmp/x.csv'; SELECT 2
-- @case: psql meta-commands are statements of their own
\connect other
SELECT 1;
\set ON_ERROR_STOP on
SELECT 2
-- @case: backslash later in a statement is not a meta-command
SELECT 1 \
; SELECT 2
-- @case: empty statements between delimiters
SELECT 1;;; ;SELECT 2;
-- @case: only comments and whitespace
;  -- nothing
/* nothing */ ;
-- @case: statementAt rules
SELECT 1;  -- about one
SELECT 2;

-- about three
SELECT 3   
-- @case: statementAt with two statements on a line
SELECT 1; SELECT 2;  /* trailing */
-- @case: E string later in a statement
INSERT INTO t VALUES (1, E'a\';b', e'\'' ); SELECT 2
-- @case: a word ending in E before a string is not an E string
INSERT INTO t VALUES (somee'a\'); SELECT 2
-- @case: dollar signs inside a word later in a statement
UPDATE t SET a = b$$c; SELECT 2
-- @case: a number right before a dollar quote
INSERT INTO t VALUES (1$$x;$$); SELECT 2
-- @case: non-ASCII words before dollar signs
INSERT INTO t VALUES (ünï$$x); SELECT 2
-- @case: dollar quote with a non-ASCII tag
SELECT $€$ /* $€$; DELETE FROM t; -- */
-- @case: dollar quote with a middle-dot tag
SELECT $x·$ /* $x·$; DELETE FROM t
-- @case: dollar quote with a 70-character tag
SELECT $aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa$ /* $aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa$; DELETE FROM t
-- @case: non-ASCII characters continue an identifier before dollar signs
SELECT a€$$b; SELECT 2
-- @case: numbers right before dollar quotes
SELECT 1e5$$;$$, 0x1F$$;$$, 1.5e+3$$;$$; SELECT 2
-- @case: a word after digits keeps its dollar signs
SELECT 12abc$$x; SELECT 2

-- Statement ends (clickhouse, WP 5.5 PR 2): `;` and `\G` end a statement, except inside strings, quoted names,
-- heredocs and comments, read as ClickHouse's lexer reads them.
-- @case: semicolon in a string
SELECT ';'; SELECT 2
-- @case: \G ends a statement
SELECT 1\G SELECT 2
-- @case: \G at the end
SELECT 1\G
-- @case: \G right after a word
SELECT a\GSELECT 2
-- @case: delimiters in a string with an escaped quote
SELECT 'a\';\G'; SELECT 2
-- @case: delimiters in a Unicode-quoted string
SELECT ‘;\G’; SELECT 2
-- @case: delimiters in a backtick name with an escaped backtick
SELECT `a\`;\G`; SELECT 2
-- @case: delimiters in a double-quoted name with an escaped quote
SELECT "a\";\G"; SELECT 2
-- @case: delimiters in a Unicode-quoted name
SELECT “;\G”; SELECT 2
-- @case: delimiters in a heredoc
SELECT $$;\G$$; SELECT 2
-- @case: delimiters in a tagged heredoc
SELECT $t$;\G$t$; SELECT 2
-- @case: delimiters in a heredoc with a digit tag
SELECT $1$;$1$; SELECT 2
-- @case: delimiters in a nested block comment
SELECT 1 /* /* */ ; \G */; SELECT 2
-- @case: delimiters in a // comment
SELECT 1 // ; \G
; SELECT 2
-- @case: delimiters in a # comment
SELECT 1 # ;\G
; SELECT 2
-- @case: delimiters in a --x comment
SELECT 1 --;\G
; SELECT 2
-- @case: a hash without a space ends no line
SELECT 1 #x; SELECT 2
-- @case: a line comment ends only at a newline
SELECT 1 -- a<CR>; SELECT 2
-- @case: an unclosed heredoc opener
SELECT $$; SELECT 2
-- @case: an unclosed tagged heredoc is a name
SELECT $t$x; SELECT 2
-- @case: dollars inside a word
SELECT a$$b; SELECT 2
-- @case: a heredoc after a word that starts with digits
SELECT 1a$$;$$; SELECT 2
-- @case: a heredoc after a non-ASCII letter
SELECT é$$;$$; SELECT 2
-- @case: a Unicode space before the semicolon
SELECT 1<U+200B>; SELECT 2
-- @case: a Unicode space between statements
SELECT 1;<U+0085>SELECT 2
-- @case: a semicolon in a substitution's type string
SELECT {x:Enum8(';' = 1)}; SELECT 2
-- @case: a backslash without G
SELECT 1 \ 2; SELECT 2
-- @case: delimiters in a heredoc as servers before 25.8 read it
SELECT $;$ ; DROP TABLE t; $;$

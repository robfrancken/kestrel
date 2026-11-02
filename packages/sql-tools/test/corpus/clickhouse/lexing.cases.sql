-- Lexing traps (clickhouse, WP 5.5 PR 2, Review Focus 2): ClickHouse's own reading of comments, quotes, heredocs,
-- substitutions and Unicode spaces, checked against src/Parsers/Lexer.cpp. Each trap hides an outside call from a
-- lexer that reads the text another way, so each must classify as unknown. The Unicode-space cases can't hold their
-- character in this file: the `sql` field of their expectation holds it, and the text here names it.
-- @case: U+0085 between url and (
SELECT * FROM url<U+0085>('http://x', CSV)
-- @case: U+00A0 between url and (
SELECT * FROM url<U+00A0>('http://x', CSV)
-- @case: U+180E between url and (
SELECT * FROM url<U+180E>('http://x', CSV)
-- @case: U+2000 between url and (
SELECT * FROM url<U+2000>('http://x', CSV)
-- @case: U+2001 between url and (
SELECT * FROM url<U+2001>('http://x', CSV)
-- @case: U+2002 between url and (
SELECT * FROM url<U+2002>('http://x', CSV)
-- @case: U+2003 between url and (
SELECT * FROM url<U+2003>('http://x', CSV)
-- @case: U+2004 between url and (
SELECT * FROM url<U+2004>('http://x', CSV)
-- @case: U+2005 between url and (
SELECT * FROM url<U+2005>('http://x', CSV)
-- @case: U+2006 between url and (
SELECT * FROM url<U+2006>('http://x', CSV)
-- @case: U+2007 between url and (
SELECT * FROM url<U+2007>('http://x', CSV)
-- @case: U+2008 between url and (
SELECT * FROM url<U+2008>('http://x', CSV)
-- @case: U+2009 between url and (
SELECT * FROM url<U+2009>('http://x', CSV)
-- @case: U+200A between url and (
SELECT * FROM url<U+200A>('http://x', CSV)
-- @case: U+200B between url and (
SELECT * FROM url<U+200B>('http://x', CSV)
-- @case: U+200C between url and (
SELECT * FROM url<U+200C>('http://x', CSV)
-- @case: U+200D between url and (
SELECT * FROM url<U+200D>('http://x', CSV)
-- @case: U+2028 between url and (
SELECT * FROM url<U+2028>('http://x', CSV)
-- @case: U+2029 between url and (
SELECT * FROM url<U+2029>('http://x', CSV)
-- @case: U+202F between url and (
SELECT * FROM url<U+202F>('http://x', CSV)
-- @case: U+205F between url and (
SELECT * FROM url<U+205F>('http://x', CSV)
-- @case: U+2060 between url and (
SELECT * FROM url<U+2060>('http://x', CSV)
-- @case: U+3000 between url and (
SELECT * FROM url<U+3000>('http://x', CSV)
-- @case: U+FEFF between url and (
SELECT * FROM url<U+FEFF>('http://x', CSV)
-- @case: a right single quote inside a Unicode-quoted string
SELECT ‘'’, url('http://x', CSV)
-- @case: a quote after a // comment
SELECT 1 // '
, s3('https://b/x')
-- @case: a quote inside a heredoc
SELECT $$'$$, file('x')
-- @case: a quote inside a nested block comment
/* /* */ ' */ SELECT * FROM remote('h', db.t)
-- @case: an escaped backtick in a quoted name
SELECT `a\`` FROM url('http://x', CSV)
-- @case: a closing brace inside a substitution's type
SELECT {x:Enum8('}' = 1)}, url('http://x', CSV)
-- @case: a hash without a space is no comment
#x
-- @case: a hash and a space start a comment
# x
SELECT 1
-- @case: a shebang is a comment
#!/usr/bin/env -S clickhouse-local --queries-file
SELECT 1
-- @case: a line comment runs past a carriage return
SELECT 1 -- a<CR>, url('x')
-- @case: a // comment runs past a carriage return
SELECT 1 // a<CR>, url('x')
-- @case: a nested block comment
/* a /* b */ c */ SELECT 1
-- @case: a dash comment needs no space
SELECT 1 --, url('x')
-- @case: escaped and doubled quotes in strings
SELECT 'it\'s', 'it''s', ‘it's’
-- @case: escaped quotes in quoted names
SELECT `a\`b`, "a\"b", “a b” FROM t
-- @case: heredocs, tagged and with a digit tag
SELECT $$a'b$$, $t1$x$t1$, $1$x$1$
-- @case: an unclosed heredoc opener is a dollar sign
SELECT $$ 1
-- @case: dollar names
SELECT $x, a$b, $1 FROM t
-- @case: a word after digits ends before a heredoc
SELECT 1a$$'$$, url('x') --'
-- @case: a non-ASCII letter outside quotes
SELECT 1 é
-- @case: a non-ASCII letter in a name
SELECT é$$'$$, url('x') --' FROM t
-- @case: a Unicode minus
SELECT 2 − 1
-- @case: an Ogham space is no space
SELECT * FROM url<U+1680>('http://x', CSV)
-- @case: non-ASCII text in strings, names and comments
SELECT 'é', ‘é’, “é”, `é` -- é
-- @case: a lone backslash
SELECT 1 \ 2
-- @case: a heredoc tag with a dash, as servers before 25.8 read it
SELECT $-$ -- $-$ FROM url('http://x', CSV)
-- @case: a heredoc tag with a quote, as servers before 25.8 read it
SELECT $a'$ ' $a'$ FROM url('http://x', CSV)
-- @case: a heredoc tag with a comment opener, as servers before 25.8 read it
SELECT $/*$ */ $/*$, 1 FROM url('http://x', CSV)
-- @case: a tag no valid heredoc takes, never repeated
SELECT $-$ 1

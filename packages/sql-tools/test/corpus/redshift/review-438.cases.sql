-- The probes of the security review of #438 (WP 5.6 PR 2): Redshift's third reading of an E'…' string, with no
-- escapes at all.
-- @case: E string with an escaped quote
SELECT E'a\'; DELETE FROM t; --'
-- @case: lower-case e string with an escaped quote
SELECT e'a\'; DELETE FROM t; --'
-- @case: E string without a backslash
SELECT E'a', 1

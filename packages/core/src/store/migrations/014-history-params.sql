-- WP 5.13: the values a query.run used, as history keeps them (secret-looking keys redacted, long values as a
-- preview): a JSON object of CellValues by parameter key, NULL for a run without parameters. Only the SQL text is in
-- the full-text index, so values aren't searchable.
ALTER TABLE query_history ADD COLUMN params TEXT;

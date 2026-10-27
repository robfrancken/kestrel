-- Review Phase 3 plan §3.3.5 (WP 14.18): a GitLab sign-off may also answer the project's external status check of the
-- check's name (its response's id and URL), and Request changes withdraws the tester's standing approval: unapproved
-- is NULL when the sign-off asks for none, 0 until that call succeeds (so Retry the rest makes it), 1 once it has.
ALTER TABLE review_submissions ADD COLUMN external_id TEXT;
ALTER TABLE review_submissions ADD COLUMN external_url TEXT;
ALTER TABLE review_submissions ADD COLUMN unapproved INTEGER;

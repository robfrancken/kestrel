-- Review Phase 3 plan §3.6 (WP 14.16, 2.65.0): a side-by-side review window captures both views, the base site's and
-- the branch's, and each capture names its side. NULL for a window with one view, as every capture before this was.
ALTER TABLE review_captures ADD COLUMN side TEXT CHECK (side IN ('base', 'branch'));

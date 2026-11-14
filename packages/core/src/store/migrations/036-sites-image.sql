-- Image sites (2.73.0; review Phase 3 plan §3.5, WP 13.24): an image site's image as JSON (SiteImageRecord): what it
-- runs, by digest, and how the core reaches its container. NULL for every other site, as for every site before this.
ALTER TABLE sites ADD COLUMN image TEXT;

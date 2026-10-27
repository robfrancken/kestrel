-- WP 14.14a follow-up (REVIEW-26): findings.list and snapshots' diff lookup after a restart read only what they show.
-- A finding's title, its counts (JSON: what the list shows) and its step diff (JSON, NULL for none) leave the bundle
-- for their own columns, so the list never parses the copied records and the lookup parses only the diff. The
-- findings stored before are moved over here; bytes stays the finding's JSON.
ALTER TABLE review_findings ADD COLUMN title TEXT NOT NULL DEFAULT '';
ALTER TABLE review_findings ADD COLUMN counts TEXT NOT NULL DEFAULT '{}';
ALTER TABLE review_findings ADD COLUMN diff TEXT;

UPDATE review_findings SET
  title = json_extract(bundle, '$.title'),
  counts = json_object(
    'requests', json_array_length(bundle, '$.requests'),
    'queries', (SELECT coalesce(sum(json_array_length(r.value, '$.queries')), 0)
                FROM json_each(review_findings.bundle, '$.requests') AS r),
    'exceptions', (SELECT coalesce(sum(json_array_length(r.value, '$.exceptions')), 0)
                   FROM json_each(review_findings.bundle, '$.requests') AS r),
    'logs', (SELECT coalesce(sum(json_array_length(r.value, '$.logs')), 0)
             FROM json_each(review_findings.bundle, '$.requests') AS r),
    'mail', (SELECT coalesce(sum(json_array_length(r.value, '$.mail')), 0)
             FROM json_each(review_findings.bundle, '$.requests') AS r),
    'jobs', (SELECT coalesce(sum(json_array_length(r.value, '$.jobs')), 0)
             FROM json_each(review_findings.bundle, '$.requests') AS r),
    'tables', coalesce(json_array_length(bundle, '$.diff.tables'), 0),
    'rows', (SELECT coalesce(sum(json_array_length(t.value, '$.inserted') + json_array_length(t.value, '$.updated')
                                 + json_array_length(t.value, '$.deleted')), 0)
             FROM json_each(review_findings.bundle, '$.diff.tables') AS t)
  ),
  diff = json_extract(bundle, '$.diff'),
  bundle = json_remove(bundle, '$.title', '$.diff');

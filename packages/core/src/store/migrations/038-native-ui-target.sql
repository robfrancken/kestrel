-- #886's follow-up (2.80.0): the loopback port a native instance's web UI listens on (Mailpit's, RustFS's console),
-- which only the core knows; the router serves ui_port, the advertised one, in front of it with a Host check. Chosen at
-- every start, and kept so a re-adopted instance keeps its route. NULL for an instance without a UI, and for one last
-- started before this, which listens on ui_port itself until its next start.
ALTER TABLE native_services ADD COLUMN ui_target INTEGER;

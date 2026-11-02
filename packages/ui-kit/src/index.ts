// @suite/ui-kit: the Common* wrappers, their prefixed helpers and types, and cn() (spec 03 §2.1, rule 3).
// The theme is a separate entry: @suite/ui-kit/styles.css. The gallery is @suite/ui-kit/gallery.
export * from './common';
// Written by hand, outside the generated families (WP 5.22 §3.7).
export * from './common/config-provider';
export { cn } from './lib/utils';

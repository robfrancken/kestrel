// @suite/ui-kit: the Common* wrappers, their prefixed helpers and types, and cn() (spec 03 §2.1, rule 3).
// The theme is a separate entry: @suite/ui-kit/styles.css. The gallery is @suite/ui-kit/gallery.
export * from './common';
// Written by hand, outside the generated families (WP 5.22 §3.7).
export * from './common/config-provider';
// Written by hand: the UI design pass's shared page patterns (UI-1b, UI-14).
export * from './common/empty-state';
export * from './common/loading-rows';
export * from './common/more-fold';
export * from './common/notice';
export * from './common/page-header';
export * from './common/radio-card';
export * from './common/setting-row';
export * from './common/status-line';
// Written by hand: the parts of the UI design pass's v2 language (§1b).
export * from './common/action-pill';
export * from './common/chip';
export * from './common/icon-tile';
export * from './common/list-card';
export * from './common/progress-ring';
export * from './common/segmented';
export * from './common/sparkline';
export * from './common/stat-tile';
export * from './common/type-to-confirm';
export {
  ACCENTED_APPLETS as COMMON_ACCENTED_APPLETS,
  appletAccent as commonAppletAccent,
  type AccentedApplet as CommonAccentedApplet,
} from './lib/accents';
export { cn } from './lib/utils';
export {
  SEGMENTED_ITEM as COMMON_SEGMENTED_ITEM,
  SEGMENTED_TRACK as COMMON_SEGMENTED_TRACK,
} from './lib/variants';

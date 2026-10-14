// Foreign keys in the renderer (database 1.x §3.4; README.md). Any feature may import it, like `shared/edits`.

export { referencedRowTarget, relatedRef } from './related-ref';
export {
  DISPLAY_NAMES,
  displayChoices,
  fkDisplayKey,
  isTextColumn,
  KEYS_ONLY,
  pickDisplayColumn,
} from './display';
export { cellText, cutText, LABEL_LIMIT } from './cell-text';
export {
  createForeignKeyLookup,
  LOOKUP_LIMIT,
  LOOKUP_TIMEOUT_MS,
  narrowestKey,
  type LookupCore,
  type LookupInput,
} from './lookup';
export {
  REFERENCE_MENU_LIMIT,
  REFERENCE_ROW_LIMIT,
  referenceFilter,
  resolveReferences,
  rowReference,
  type ReferenceBlock,
  type ResolvedReference,
} from './references';
export { default as ForeignKeyPicker } from './ForeignKeyPicker.vue';
export { fill, foreignKeyLabels, type ForeignKeyPickerLabels } from './labels';
export { otherKeys, setOtherKeys } from './other-keys';

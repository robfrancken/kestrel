/**
 * App-wide wrapper defaults for FreeTable's dense desktop UI (spec 03 §2.3).
 * Every entry is explained in src/common/DEFAULTS.md and checked by the generated family tests.
 * `props` values are TypeScript source text; `class` is prepended to the consumer's class, which wins on conflicts.
 * @type {Readonly<Record<string, { props?: Readonly<Record<string, string>>, class?: string }>>}
 */
export const WRAPPER_DEFAULTS = {
  CommonButton: { props: { size: "'sm'" } },
  CommonInput: { class: 'h-8' },
  CommonSelectTrigger: { props: { size: "'sm'" } },
  CommonToggle: { props: { size: "'sm'" } },
  CommonToggleGroup: { props: { size: "'sm'" } },
  CommonSonner: { props: { position: "'bottom-right'" } },
};

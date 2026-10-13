// @suite/ui-kit/themes: theme data, colour maths and the validator (theming design §3, §4). No Vue, no DOM at module
// load, nothing from src/ui or src/common: the core and the mock core load this entry in Node (spec §10).
export { contrastRatio, over, parseColor, toHex, toOklch, type Oklch, type Rgba } from './color';

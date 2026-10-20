// @suite/ui-kit/themes: theme data, colour maths, the validator and the shapes' radii (theming design §3, §4). No Vue,
// no DOM at module load, nothing from src/ui or src/common: the core and the mock core load this entry in Node (§10).
export { applyThemeToElement, themeBackgroundHex, themeVariables } from './apply';
export { BUILTIN_THEMES, BUILTIN_VALIDATION, builtinTheme, isBuiltinThemeId } from './builtins';
export { contrastRatio, mix, over, parseColor, toHex, toOklch, type Oklch, type Rgba } from './color';
export { ladderTheme, type LadderInput, type StatusTone } from './ladder';
export { baseFor, resolveTheme } from './resolve';
export { SHAPE_RADII, shapeVariables, type RadiusStep, type Shape } from './shape';
export { NON_TEXT_PAIRS, TEXT_PAIRS, validateTheme, type ValidateOptions } from './validate';

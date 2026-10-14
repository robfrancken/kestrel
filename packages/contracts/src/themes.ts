import { z } from 'zod';

// Theming design §3 and §5: the token lists, theme ids and the wire shapes of themes. The token lists are the single
// source of truth for tokens: built-in themes, `styles.css` and the validator are all checked against them. The
// design language (design-language design §2.2) only appends to them, so T1's tokens keep their order.

/** UI tokens, written as `--<token>` (shadcn's names plus `warning` and `success`, then the design language's). */
export const UI_TOKENS = [
  'background',
  'foreground',
  'card',
  'card-foreground',
  'popover',
  'popover-foreground',
  'primary',
  'primary-foreground',
  'secondary',
  'secondary-foreground',
  'muted',
  'muted-foreground',
  'accent',
  'accent-foreground',
  'destructive',
  'border',
  'input',
  'ring',
  'chart-1',
  'chart-2',
  'chart-3',
  'chart-4',
  'chart-5',
  'sidebar',
  'sidebar-foreground',
  'sidebar-primary',
  'sidebar-primary-foreground',
  'sidebar-accent',
  'sidebar-accent-foreground',
  'sidebar-border',
  'sidebar-ring',
  'warning',
  'success',
  // Design-language design §2.2. Ladder rungs shadcn already has stay on shadcn's tokens (THEME_LADDER), so no role
  // gets two tokens: the spec's `accent` rung is `accent-strong`, its `status-success` / `status-warning` are
  // `success` / `warning`, and `shadow` is the overlay shadow's colour (its geometry is CSS).
  'text-3',
  'line-faint',
  'accent-strong',
  'accent-soft',
  'accent-ring',
  'selection-bar',
  'success-soft',
  'warning-soft',
  'danger',
  'danger-soft',
  'neutral',
  'neutral-soft',
  'shadow',
] as const;

/** SQL editor tokens, written as `--editor-<token>`. */
export const EDITOR_TOKENS = [
  'keyword',
  'string',
  'number',
  'comment',
  'operator',
  'function',
  'current-statement',
  'error',
] as const;

/** Result grid tokens, written as `--grid-<token>`. */
export const GRID_TOKENS = [
  'header',
  'gridline',
  'row-alt',
  'row-hover',
  'selection',
  'selection-border',
  'active-cell',
  'dirty',
  'inserted',
  'deleted',
  'null',
] as const;

/** Environment tag tokens, written as `--env-<token>`. */
export const ENV_TOKENS = [
  'local',
  'local-foreground',
  'development',
  'development-foreground',
  'testing',
  'testing-foreground',
  'staging',
  'staging-foreground',
  'production',
  'production-foreground',
  // Design-language design §3 item 5, the environment cues: `-soft` fills the pill and washes the title bar,
  // `-border` outlines the pill and rings its dot, `-text` is the pill's text.
  'local-soft',
  'local-border',
  'local-text',
  'development-soft',
  'development-border',
  'development-text',
  'testing-soft',
  'testing-border',
  'testing-text',
  'staging-soft',
  'staging-border',
  'staging-text',
  'production-soft',
  'production-border',
  'production-text',
] as const;

export type UiToken = (typeof UI_TOKENS)[number];
export type EditorToken = (typeof EDITOR_TOKENS)[number];
export type GridToken = (typeof GRID_TOKENS)[number];
export type EnvToken = (typeof ENV_TOKENS)[number];

/** The design language's colour ladder (design-language design §2.2): each rung and the UI token that holds it. */
export const THEME_LADDER = {
  frame: 'sidebar',
  'surface-1': 'card',
  'surface-2': 'background',
  'surface-3': 'accent',
  line: 'border',
  'line-strong': 'input',
  'line-faint': 'line-faint',
  text: 'foreground',
  'text-2': 'muted-foreground',
  'text-3': 'text-3',
  accent: 'accent-strong',
  'accent-soft': 'accent-soft',
  'accent-ring': 'accent-ring',
  primary: 'primary',
  'primary-foreground': 'primary-foreground',
  'selection-bar': 'selection-bar',
} as const satisfies Readonly<Record<string, UiToken>>;

export type LadderRung = keyof typeof THEME_LADDER;

export type ThemeGroup = 'tokens' | 'editor' | 'grid' | 'env';

/** CSS custom property prefix per group: tokens → `--`, editor → `--editor-`, grid → `--grid-`, env → `--env-`. */
export const THEME_GROUPS: Readonly<Record<ThemeGroup, { prefix: string; keys: readonly string[] }>> = {
  tokens: { prefix: '--', keys: UI_TOKENS },
  editor: { prefix: '--editor-', keys: EDITOR_TOKENS },
  grid: { prefix: '--grid-', keys: GRID_TOKENS },
  env: { prefix: '--env-', keys: ENV_TOKENS },
};

/** '#rrggbb', '#rrggbbaa', 'oklch(L C H)' or 'oklch(L C H / A)'; L and A may be percentages. */
export type Color = string;

const NUMBER = String.raw`(?:\d+(?:\.\d+)?|\.\d+)`;
const COLOR_PATTERN = new RegExp(
  String.raw`^(?:#[0-9a-f]{6}(?:[0-9a-f]{2})?|oklch\(\s*${NUMBER}%?\s+${NUMBER}\s+${NUMBER}(?:\s*/\s*${NUMBER}%?)?\s*\))$`,
  'i',
);

/** The syntax of a colour only: whether its values are in range is the validator's job. */
export const ColorSchema = z.string().regex(COLOR_PATTERN);

/** The built-ins (design-language design DL3), in the order Settings and `themes.list` show them. */
export const BUILTIN_THEME_IDS = [
  'graphite',
  'graphite-light',
  'indigo',
  'daylight',
  'glacier',
  'plum',
  'paper',
  'hc-light',
  'hc-dark',
  'solarized-light',
  'solarized-dark',
  'nord',
  'dracula',
] as const;

export type BuiltinThemeId = (typeof BUILTIN_THEME_IDS)[number];

/**
 * The theming spec's Light and Dark, retired by the design language (DL3): accepted as input, read as their Graphite
 * twin, so saved settings and custom files that name them keep working.
 */
export const RETIRED_THEME_IDS = {
  light: 'graphite-light',
  dark: 'graphite',
} as const satisfies Readonly<Record<string, BuiltinThemeId>>;

export type RetiredThemeId = keyof typeof RETIRED_THEME_IDS;

export const CUSTOM_THEME_PREFIX = 'custom:';

/**
 * File name stem of a custom theme (`<dataFolder>/themes/<name>.json`): no separators, no leading dot, 1–64
 * characters, and never `..` (`isCustomThemeName`), so an id can't name a path outside the themes folder.
 */
export const CUSTOM_THEME_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/;

export function isCustomThemeName(name: string): boolean {
  return CUSTOM_THEME_NAME_PATTERN.test(name) && !name.includes('..');
}

export const CustomThemeIdSchema = z
  .templateLiteral([CUSTOM_THEME_PREFIX, z.string()])
  .refine((id) => isCustomThemeName(id.slice(CUSTOM_THEME_PREFIX.length)), 'Invalid custom theme name');

/** A built-in or custom theme id; a retired id parses as its Graphite twin, so it is never an output. */
export const ThemeIdSchema = z.union([
  z.enum(BUILTIN_THEME_IDS),
  z.enum(['light', 'dark']).transform((id) => RETIRED_THEME_IDS[id]),
  CustomThemeIdSchema,
]);

export type ThemeId = z.output<typeof ThemeIdSchema>;

export type ThemeKind = 'light' | 'dark';

export const ThemeKindSchema = z.enum(['light', 'dark']);

/**
 * The built-in a mode uses when its setting names no usable theme, and a custom theme's default base: the Graphite
 * twins (design-language design DL1).
 */
export const DEFAULT_THEME_FOR_KIND: Readonly<Record<ThemeKind, BuiltinThemeId>> = {
  light: 'graphite-light',
  dark: 'graphite',
};

export const THEME_FILE_MAX_BYTES = 256 * 1024;

/** A theme as authored: any group may set only some of its tokens. */
export interface Theme {
  id: ThemeId;
  name: string;
  kind: ThemeKind;
  tokens: Partial<Record<UiToken, Color>>;
  editor?: Partial<Record<EditorToken, Color>>;
  grid?: Partial<Record<GridToken, Color>>;
  env?: Partial<Record<EnvToken, Color>>;
}

/** A theme with its base filled in: every group, every token. */
export interface ResolvedTheme {
  id: ThemeId;
  name: string;
  kind: ThemeKind;
  tokens: Record<UiToken, Color>;
  editor: Record<EditorToken, Color>;
  grid: Record<GridToken, Color>;
  env: Record<EnvToken, Color>;
}

/**
 * A custom theme file (theming design §5). Keys are lenient (unknown tokens, an unknown `extends` and unknown
 * top-level keys parse) so the validator can report them as problems; `version` and `kind` are strict.
 */
export interface ThemeFile {
  version: 1;
  name: string; // 1–64 characters
  kind: ThemeKind;
  extends?: string; // a built-in id; default DEFAULT_THEME_FOR_KIND[kind]
  tokens?: Record<string, string>;
  editor?: Record<string, string>;
  grid?: Record<string, string>;
  env?: Record<string, string>;
  [key: string]: unknown;
}

export type ThemeProblemCode =
  | 'syntax'
  | 'invalidColor'
  | 'unknownKey'
  | 'unknownBase'
  | 'textContrast'
  | 'nonTextContrast'
  | 'envContrast'
  | 'envHue'
  | 'envWash'; // an environment's `-soft` colour is more than 18 % opaque (design-language design §3 item 5)

export interface ThemeProblem {
  code: ThemeProblemCode;
  key: string; // 'tokens.primary', 'env.production', 'extends'; '' for syntax
  against: string | null; // the other key of a contrast pair, e.g. 'tokens.background'
  ratio: number | null;
  required: number | null;
  line: number | null; // syntax only
  replaced: boolean; // the value was replaced by the base theme's (environment safety)
}

export interface ThemeSummary {
  id: ThemeId;
  name: string;
  kind: ThemeKind;
  source: 'builtin' | 'custom';
  problems: number;
}

/** What `themes.import` converted, without saving anything. */
export interface ThemeImportResult {
  file: ThemeFile; // what themes.save would write
  theme: ResolvedTheme; // for the preview card; id is 'custom:<fileName>'
  problems: ThemeProblem[];
  fileName: string; // suggested, already slugified
  format: 'vscode-json' | 'vscode-vsix' | 'native';
  choices: { index: number; label: string }[]; // the .vsix's themes; [] for a single .json
  picked: number; // index into choices; 0 when there are none
}

/** `THEME_EXISTS`'s data: `themes.save` without `overwrite` onto an existing file. */
export interface ThemeExistsData {
  id: `custom:${string}`;
}

export type ThemeInvalidReason =
  | 'syntax'
  | 'notATheme'
  | 'tooLarge'
  | 'tooManyEntries'
  | 'unsafeEntry'
  | 'nestedArchive'
  | 'noThemes'
  | 'unsupportedType';

/** `THEME_INVALID`'s data: a file that can't be read as a theme. */
export interface ThemeInvalidData {
  reason: ThemeInvalidReason;
  line?: number; // syntax only
}

const partialGroup = <K extends readonly [string, ...string[]]>(keys: K) =>
  z.partialRecord(z.enum(keys), ColorSchema);
const completeGroup = <K extends readonly [string, ...string[]]>(keys: K) =>
  z.record(z.enum(keys), ColorSchema);
const fileGroup = z.record(z.string(), z.string()).optional();

export const ThemeSchema = z.object({
  id: ThemeIdSchema,
  name: z.string(),
  kind: ThemeKindSchema,
  tokens: partialGroup(UI_TOKENS),
  editor: partialGroup(EDITOR_TOKENS).optional(),
  grid: partialGroup(GRID_TOKENS).optional(),
  env: partialGroup(ENV_TOKENS).optional(),
});

export const ResolvedThemeSchema = z.object({
  id: ThemeIdSchema,
  name: z.string(),
  kind: ThemeKindSchema,
  tokens: completeGroup(UI_TOKENS),
  editor: completeGroup(EDITOR_TOKENS),
  grid: completeGroup(GRID_TOKENS),
  env: completeGroup(ENV_TOKENS),
});

export const ThemeFileSchema = z.looseObject({
  version: z.literal(1),
  name: z.string().min(1).max(64),
  kind: ThemeKindSchema,
  extends: z.string().optional(),
  tokens: fileGroup,
  editor: fileGroup,
  grid: fileGroup,
  env: fileGroup,
});

export const ThemeProblemCodeSchema = z.enum([
  'syntax',
  'invalidColor',
  'unknownKey',
  'unknownBase',
  'textContrast',
  'nonTextContrast',
  'envContrast',
  'envHue',
  'envWash',
]);

export const ThemeProblemSchema = z.object({
  code: ThemeProblemCodeSchema,
  key: z.string(),
  against: z.string().nullable(),
  ratio: z.number().nullable(),
  required: z.number().nullable(),
  line: z.number().int().nullable(),
  replaced: z.boolean(),
});

export const ThemeSummarySchema = z.object({
  id: ThemeIdSchema,
  name: z.string(),
  kind: ThemeKindSchema,
  source: z.enum(['builtin', 'custom']),
  problems: z.number().int().nonnegative(),
});

export const ThemeImportResultSchema = z.object({
  file: ThemeFileSchema,
  theme: ResolvedThemeSchema,
  problems: z.array(ThemeProblemSchema),
  fileName: z.string(),
  format: z.enum(['vscode-json', 'vscode-vsix', 'native']),
  choices: z.array(z.object({ index: z.number().int().nonnegative(), label: z.string() })),
  picked: z.number().int().nonnegative(),
});

export const ThemeExistsDataSchema = z.object({ id: CustomThemeIdSchema });

export const ThemeInvalidDataSchema = z.object({
  reason: z.enum([
    'syntax',
    'notATheme',
    'tooLarge',
    'tooManyEntries',
    'unsafeEntry',
    'nestedArchive',
    'noThemes',
    'unsupportedType',
  ]),
  line: z.number().int().positive().optional(),
});

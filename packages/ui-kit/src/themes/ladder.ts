import {
  THEME_LADDER,
  type BuiltinThemeId,
  type Color,
  type EnvironmentTag,
  type EnvToken,
  type LadderRung,
  type ResolvedTheme,
  type ThemeKind,
  type UiToken,
} from '@suite/contracts';

// Design-language design §2.2: every theme is written on the colour ladder, and ladderTheme() derives the rest. The
// rungs land on the tokens THEME_LADDER names, and shadcn's other tokens are filled from those same rungs, so the two
// can't drift apart.

export type StatusTone = 'success' | 'warning' | 'neutral' | 'danger';

export interface LadderInput {
  id: BuiltinThemeId;
  name: string;
  kind: ThemeKind;
  /** The sixteen rungs (THEME_LADDER). */
  ladder: Record<LadderRung, Color>;
  /** The focus ring; `ladder['text-3']` when left out. */
  ring?: Color;
  /** Status pills and job states: the text and its soft fill. */
  status: Record<StatusTone, { text: Color; soft: Color }>;
  syntax: { keyword: Color; string: Color; number: Color; function: Color };
  /** Grid colours that aren't a rung. */
  grid: { 'row-alt': Color; 'row-hover': Color; dirty: Color; inserted: Color; deleted: Color };
  /** The overlay shadow's colour; its geometry is CSS (--suite-shadow-overlay). */
  shadow: Color;
  /** Environment cues (§3 item 5): the colour, text on it, the soft wash and pill fill, the pill's outline and text. */
  env: Record<EnvironmentTag, { color: Color; foreground: Color; soft: Color; border: Color; text: Color }>;
}

/** A complete theme from the ladder (design-language spec §2.2). Pure; built-ins are written with it. */
export function ladderTheme(input: LadderInput): ResolvedTheme {
  const { ladder, status, syntax } = input;
  const ring = input.ring ?? ladder['text-3'];
  const rungs = Object.fromEntries(
    Object.entries(THEME_LADDER).map(([rung, token]) => [token, ladder[rung as LadderRung]]),
  ) as Record<(typeof THEME_LADDER)[LadderRung], Color>;
  const tokens: Record<UiToken, Color> = {
    ...rungs,
    'card-foreground': ladder.text,
    popover: ladder['surface-1'],
    'popover-foreground': ladder.text,
    secondary: ladder['surface-3'],
    'secondary-foreground': ladder.text,
    muted: ladder['surface-3'],
    'accent-foreground': ladder.text,
    destructive: status.danger.text,
    ring,
    'chart-1': syntax.function,
    'chart-2': syntax.string,
    'chart-3': syntax.number,
    'chart-4': syntax.keyword,
    'chart-5': status.danger.text,
    'sidebar-foreground': ladder.text,
    'sidebar-primary': ladder.primary,
    'sidebar-primary-foreground': ladder['primary-foreground'],
    'sidebar-accent': ladder['surface-3'],
    'sidebar-accent-foreground': ladder.text,
    'sidebar-border': ladder.line,
    'sidebar-ring': ring,
    success: status.success.text,
    'success-soft': status.success.soft,
    warning: status.warning.text,
    'warning-soft': status.warning.soft,
    danger: status.danger.text,
    'danger-soft': status.danger.soft,
    neutral: status.neutral.text,
    'neutral-soft': status.neutral.soft,
    shadow: input.shadow,
  };
  const env = Object.fromEntries(
    Object.entries(input.env).flatMap(([tag, cue]) => [
      [tag, cue.color],
      [`${tag}-foreground`, cue.foreground],
      [`${tag}-soft`, cue.soft],
      [`${tag}-border`, cue.border],
      [`${tag}-text`, cue.text],
    ]),
  ) as Record<EnvToken, Color>;
  return {
    id: input.id,
    name: input.name,
    kind: input.kind,
    tokens,
    editor: {
      ...syntax,
      comment: ladder['text-3'],
      operator: ladder['text-2'],
      'current-statement': ladder['surface-3'],
      error: status.danger.text,
    },
    grid: {
      header: ladder['surface-2'],
      gridline: ladder['line-faint'],
      selection: ladder['accent-soft'],
      'selection-border': ladder['selection-bar'],
      'active-cell': ladder.accent,
      null: ladder['text-2'],
      ...input.grid,
    },
    env,
  };
}

import type { EditorToken, ThemeGroup } from '@suite/contracts';

// Theming design §5, §10: the fixed table from VS Code theme colours and TextMate scopes to {brand} tokens. It maps
// only to existing tokens (TH1). The `variable` scopes have no token here: the SQL editor doesn't colour variables, so
// they stay with the base theme.

/** VS Code `colors` key → `group.token`; when two keys fill one token, the later one wins. */
export const VSCODE_COLOR_MAP: Readonly<Record<string, `${ThemeGroup}.${string}`>> = {
  'editor.background': 'tokens.background',
  'editor.foreground': 'tokens.foreground',
  'sideBar.background': 'tokens.sidebar',
  'sideBar.foreground': 'tokens.sidebar-foreground',
  'sideBar.border': 'tokens.sidebar-border',
  focusBorder: 'tokens.ring',
  'button.background': 'tokens.primary',
  'button.foreground': 'tokens.primary-foreground',
  'editorWidget.background': 'tokens.popover',
  'editorWidget.foreground': 'tokens.popover-foreground',
  'list.hoverBackground': 'tokens.accent',
  'list.hoverForeground': 'tokens.accent-foreground',
  'panel.border': 'tokens.border',
  'input.border': 'tokens.input',
  descriptionForeground: 'tokens.muted-foreground',
  errorForeground: 'tokens.destructive',
  'editorWarning.foreground': 'tokens.warning',
  'gitDecoration.addedResourceForeground': 'tokens.success',
  // Design-language tokens (design-language design §2.2) with a clear VS Code counterpart; the rest come from the base.
  'widget.shadow': 'tokens.shadow',
  'tab.activeBorder': 'tokens.selection-bar',
  disabledForeground: 'tokens.text-3',
  // The third text tier is the line numbers' colour first (design-language D5).
  'editorLineNumber.foreground': 'tokens.text-3',
  'list.inactiveSelectionBackground': 'tokens.accent-soft',
  'list.focusOutline': 'tokens.accent-ring',
  'textLink.foreground': 'tokens.accent-strong',
  'editorGroup.border': 'tokens.line-faint',
  'list.activeSelectionBackground': 'grid.selection',
  'editor.lineHighlightBackground': 'editor.current-statement',
  'editorError.foreground': 'editor.error',
};

/**
 * Editor token → the TextMate scopes that colour it, first choice first: the token takes the colour of the first scope
 * the theme colours (scope matching is in vscode.ts).
 */
export const VSCODE_SCOPE_MAP: Readonly<Partial<Record<EditorToken, readonly string[]>>> = {
  keyword: ['keyword', 'storage'],
  string: ['string'],
  number: ['constant.numeric', 'constant.language'],
  comment: ['comment'],
  operator: ['keyword.operator', 'punctuation'],
  function: ['entity.name.function', 'support.function', 'storage.type', 'entity.name.type', 'support.type'],
  error: ['invalid'],
};

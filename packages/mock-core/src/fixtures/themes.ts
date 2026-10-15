import type { ThemeFile } from '@suite/contracts';

import type { MockState } from '../runtime/state';

// Custom themes for the `themes` scenario, and the files themes.import recognises by name (theming design §5): the
// mock reads no files, so an import of one of these names returns its already-converted theme.

/** By file stem: one valid theme and one with contrast problems and a production colour that isn't red. */
export const FIXTURE_CUSTOM_THEMES: Readonly<Record<string, ThemeFile>> = {
  midnight: {
    version: 1,
    name: 'Midnight',
    kind: 'dark',
    extends: 'nord',
    tokens: { primary: '#88c0d0' },
    editor: { keyword: '#bf99b8' },
  },
  'low-contrast': {
    version: 1,
    name: 'Low Contrast',
    kind: 'light',
    tokens: { foreground: '#b0b0b0', 'muted-foreground': '#c8c8c8' },
    env: { production: '#2563eb' },
  },
};

/** What an imported file converts to: a .json has one theme, a .vsix may have several. */
export interface VsCodeLikeImport {
  format: 'vscode-json' | 'vscode-vsix' | 'native';
  themes: { label: string; file: ThemeFile }[];
}

const contractDark: ThemeFile = {
  version: 1,
  name: 'Contract Dark',
  kind: 'dark',
  extends: 'graphite',
  tokens: { background: '#1e1e1e', foreground: '#d4d4d4' },
  editor: { keyword: '#569cd6' },
};

const oneLight: ThemeFile = {
  version: 1,
  name: 'One Light',
  kind: 'light',
  extends: 'graphite-light',
  tokens: {
    background: '#fafafa',
    foreground: '#383a42',
    primary: '#4078f2',
    'primary-foreground': '#ffffff',
  },
  editor: { keyword: '#a626a4', string: '#50a14f', function: '#4078f2', comment: '#a0a1a7' },
};

const oneDark: ThemeFile = {
  version: 1,
  name: 'One Dark',
  kind: 'dark',
  extends: 'graphite',
  tokens: { background: '#282c34', foreground: '#abb2bf', sidebar: '#21252b' },
  editor: { keyword: '#c678dd', string: '#98c379', function: '#61afef', comment: '#7f848e' },
};

/** By file name (any folder): the contract test's file, a light theme and a .vsix with two themes. */
export const FAKE_IMPORT_FILES: Readonly<Record<string, VsCodeLikeImport>> = {
  'suite-contract-vscode-dark.json': {
    format: 'vscode-json',
    themes: [{ label: 'Contract Dark', file: contractDark }],
  },
  'one-light.json': { format: 'vscode-json', themes: [{ label: 'One Light', file: oneLight }] },
  'two-themes.vsix': {
    format: 'vscode-vsix',
    themes: [
      { label: 'One Dark', file: oneDark },
      { label: 'One Light', file: oneLight },
    ],
  },
};

/** The import the mock refuses as an unsafe archive. */
export const BAD_IMPORT_FILE = 'bad.vsix';

/** The `themes` scenario: both fixture themes. */
export function seedThemes(mock: MockState): void {
  for (const [stem, file] of Object.entries(FIXTURE_CUSTOM_THEMES))
    mock.customThemes.set(stem, structuredClone(file));
}

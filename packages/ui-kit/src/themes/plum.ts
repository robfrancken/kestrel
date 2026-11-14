import { ladderTheme } from './ladder';

// Plum (design-language design DL3, §2.2): a dark theme with a magenta accent and primary. The ladder, status and
// syntax values are the design canvas's (its radii aren't: shape is the user's setting, DL4); the other environment
// tags, the edit fills and the row fills were derived for a dark theme to pass every validator rule.
export const plum = ladderTheme({
  id: 'plum',
  name: 'Plum',
  kind: 'dark',
  ladder: {
    frame: '#100c12',
    'surface-1': '#161118',
    'surface-2': '#1a141d',
    'surface-3': '#251c29',
    line: '#ffe4ff12',
    'line-strong': '#ffe4ff1f',
    'line-faint': '#ffe4ff0b',
    text: '#f3ecf5',
    'text-2': '#b6a8bc',
    'text-3': '#9b8ca1',
    accent: '#f5a8ef',
    'accent-soft': '#e05ad624',
    'accent-ring': '#e05ad652',
    primary: '#e05ad6',
    'primary-foreground': '#1a0b19',
    'selection-bar': '#e05ad6',
  },
  status: {
    success: { text: '#86efac', soft: '#4ade801f' },
    warning: { text: '#fcd34d', soft: '#fbbf241f' },
    neutral: { text: '#ddd6fe', soft: '#c4b5fd1f' },
    danger: { text: '#fda4af', soft: '#fb71851f' },
  },
  syntax: { keyword: '#f0a6f7', string: '#9be7c4', number: '#ffc98a', function: '#a5c8ff' },
  grid: {
    'row-alt': '#ffe4ff05',
    'row-hover': '#251c29',
    dirty: '#facc1538',
    inserted: '#4ade802e',
    deleted: '#f8717138',
  },
  shadow: '#00000099',
  env: {
    local: {
      color: '#a1a1aa',
      foreground: '#100c12',
      soft: '#a1a1aa1f',
      border: '#a1a1aa52',
      text: '#d4d4d8',
    },
    development: {
      color: '#4ade80',
      foreground: '#100c12',
      soft: '#4ade801f',
      border: '#4ade8052',
      text: '#86efac',
    },
    testing: {
      color: '#60a5fa',
      foreground: '#100c12',
      soft: '#60a5fa1f',
      border: '#60a5fa52',
      text: '#93c5fd',
    },
    staging: {
      color: '#fbbf24',
      foreground: '#100c12',
      soft: '#fbbf241f',
      border: '#fbbf2452',
      text: '#fcd34d',
    },
    production: {
      color: '#ff5a6a',
      foreground: '#100c12',
      soft: '#ff5a6a1f',
      border: '#ff5a6a52',
      text: '#ff9aa4',
    },
  },
});

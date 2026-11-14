import { ladderTheme } from './ladder';

// Indigo night (design-language design DL3, §2.2): a dark theme with a violet accent and primary. The ladder, status
// and syntax values are the design canvas's; the other environment tags, the edit fills and the row fills were
// derived for a dark theme to pass every validator rule.
export const indigo = ladderTheme({
  id: 'indigo',
  name: 'Indigo night',
  kind: 'dark',
  ladder: {
    frame: '#09090c',
    'surface-1': '#101016',
    'surface-2': '#131319',
    'surface-3': '#1c1c25',
    line: '#ffffff12',
    'line-strong': '#ffffff1c',
    'line-faint': '#ffffff0a',
    text: '#ededf3',
    'text-2': '#a6a6b3',
    'text-3': '#8d8d99',
    accent: '#c4bbff',
    'accent-soft': '#8b7cff24',
    'accent-ring': '#8b7cff52',
    primary: '#6d5df6',
    'primary-foreground': '#ffffff',
    'selection-bar': '#8b7cff',
  },
  status: {
    success: { text: '#6ee7b7', soft: '#34d3991f' },
    warning: { text: '#fcd34d', soft: '#fbbf241f' },
    neutral: { text: '#cbd5e1', soft: '#94a3b824' },
    danger: { text: '#fda4af', soft: '#fb71851f' },
  },
  syntax: { keyword: '#b9aeff', string: '#7ee0b8', number: '#f5c26b', function: '#8fd3ff' },
  grid: {
    'row-alt': '#ffffff05',
    'row-hover': '#1c1c25',
    dirty: '#facc1538',
    inserted: '#4ade802e',
    deleted: '#f8717138',
  },
  shadow: '#00000099',
  env: {
    local: {
      color: '#a1a1aa',
      foreground: '#09090c',
      soft: '#a1a1aa1f',
      border: '#a1a1aa52',
      text: '#d4d4d8',
    },
    development: {
      color: '#4ade80',
      foreground: '#09090c',
      soft: '#4ade801f',
      border: '#4ade8052',
      text: '#86efac',
    },
    testing: {
      color: '#60a5fa',
      foreground: '#09090c',
      soft: '#60a5fa1f',
      border: '#60a5fa52',
      text: '#93c5fd',
    },
    staging: {
      color: '#fbbf24',
      foreground: '#09090c',
      soft: '#fbbf241f',
      border: '#fbbf2452',
      text: '#fcd34d',
    },
    production: {
      color: '#ff5a6a',
      foreground: '#09090c',
      soft: '#ff5a6a1f',
      border: '#ff5a6a52',
      text: '#ff9aa4',
    },
  },
});

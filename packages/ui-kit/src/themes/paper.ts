import { ladderTheme } from './ladder';

// Paper (design-language design DL3, §2.2): a warm light theme with a black primary and a violet accent. The ladder,
// status and syntax values are the design canvas's (its radii aren't: shape is the user's setting, DL4); the other
// environment tags, the edit fills, the row fills and the shadow were derived for a light theme to pass every
// validator rule.
export const paper = ladderTheme({
  id: 'paper',
  name: 'Paper',
  kind: 'light',
  ladder: {
    frame: '#f4f1ea',
    'surface-1': '#faf8f3',
    'surface-2': '#fffdf8',
    'surface-3': '#efe9de',
    line: '#281e0a17',
    'line-strong': '#281e0a26',
    'line-faint': '#281e0a0e',
    text: '#1c1915',
    'text-2': '#5a5348',
    'text-3': '#6c6458',
    accent: '#5b3fd9',
    'accent-soft': '#5b3fd917',
    'accent-ring': '#5b3fd938',
    primary: '#1c1915',
    'primary-foreground': '#fffdf8',
    'selection-bar': '#5b3fd9',
  },
  status: {
    success: { text: '#166534', soft: '#e6f4ea' },
    warning: { text: '#8a4b06', soft: '#fbf0d9' },
    neutral: { text: '#57534e', soft: '#efece6' },
    danger: { text: '#a61b2f', soft: '#fbe9ea' },
  },
  syntax: { keyword: '#6b3fc9', string: '#1c784b', number: '#9a4a07', function: '#0b6aa2' },
  grid: {
    'row-alt': '#281e0a05',
    'row-hover': '#281e0a09',
    dirty: '#ca8a0433',
    inserted: '#16a34a26',
    deleted: '#dc262626',
  },
  shadow: '#3c2d141f',
  env: {
    local: {
      color: '#71717a',
      foreground: '#ffffff',
      soft: '#71717a12',
      border: '#71717a47',
      text: '#52525b',
    },
    development: {
      color: '#15803d',
      foreground: '#ffffff',
      soft: '#15803d12',
      border: '#15803d47',
      text: '#166534',
    },
    testing: {
      color: '#2563eb',
      foreground: '#ffffff',
      soft: '#2563eb12',
      border: '#2563eb47',
      text: '#1d4ed8',
    },
    staging: {
      color: '#b45309',
      foreground: '#ffffff',
      soft: '#b4530912',
      border: '#b4530947',
      text: '#92400e',
    },
    production: {
      color: '#c8263b',
      foreground: '#ffffff',
      soft: '#c8263b12',
      border: '#c8263b47',
      text: '#a61b2f',
    },
  },
});

import { ladderTheme } from './ladder';

// Daylight (design-language design DL3, §2.2): Indigo night's light counterpart. The ladder, status and syntax values
// are the design canvas's; the other environment tags, the edit fills, the row fills and the shadow were derived for
// a light theme to pass every validator rule.
export const daylight = ladderTheme({
  id: 'daylight',
  name: 'Daylight',
  kind: 'light',
  ladder: {
    frame: '#f3f3f6',
    'surface-1': '#fbfbfd',
    'surface-2': '#ffffff',
    'surface-3': '#f0f0f5',
    line: '#0f0f1e14',
    'line-strong': '#0f0f1e21',
    'line-faint': '#0f0f1e0d',
    text: '#15151c',
    'text-2': '#555561',
    'text-3': '#6b6b77',
    accent: '#4a3be0',
    'accent-soft': '#5b4cf51a',
    'accent-ring': '#5b4cf540',
    primary: '#5b4cf5',
    'primary-foreground': '#ffffff',
    'selection-bar': '#5b4cf5',
  },
  status: {
    success: { text: '#047857', soft: '#e7f8ef' },
    warning: { text: '#92400e', soft: '#fef4dc' },
    neutral: { text: '#475569', soft: '#eef1f5' },
    danger: { text: '#be123c', soft: '#fdecef' },
  },
  syntax: { keyword: '#5b3fd9', string: '#0e7f57', number: '#a14c06', function: '#0369a1' },
  grid: {
    'row-alt': '#0f0f1e05',
    'row-hover': '#0f0f1e09',
    dirty: '#ca8a0433',
    inserted: '#16a34a26',
    deleted: '#dc262626',
  },
  shadow: '#1010281f',
  env: {
    local: {
      color: '#71717a',
      foreground: '#ffffff',
      soft: '#71717a14',
      border: '#71717a47',
      text: '#52525b',
    },
    development: {
      color: '#15803d',
      foreground: '#ffffff',
      soft: '#15803d14',
      border: '#15803d47',
      text: '#166534',
    },
    testing: {
      color: '#2563eb',
      foreground: '#ffffff',
      soft: '#2563eb14',
      border: '#2563eb47',
      text: '#1d4ed8',
    },
    staging: {
      color: '#b45309',
      foreground: '#ffffff',
      soft: '#b4530914',
      border: '#b4530947',
      text: '#92400e',
    },
    production: {
      color: '#e11d48',
      foreground: '#ffffff',
      soft: '#e11d4814',
      border: '#e11d4847',
      text: '#be123c',
    },
  },
});

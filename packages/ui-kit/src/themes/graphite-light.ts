import { ladderTheme } from './ladder';

// Graphite Light, the default light theme and Graphite's twin (design-language design DL1, §2.2): a solid black
// primary, no colour accent. The ladder, status and syntax values are the design canvas's; the other environment
// tags, the edit fills, row-alt, the shadow and the environment text were derived to pass every validator rule.
export const graphiteLight = ladderTheme({
  id: 'graphite-light',
  name: 'Graphite Light',
  kind: 'light',
  ladder: {
    frame: '#f4f4f5',
    'surface-1': '#fafafa',
    'surface-2': '#ffffff',
    'surface-3': '#efeff1',
    line: '#0a0a0c14',
    'line-strong': '#0a0a0c21',
    'line-faint': '#0a0a0c0d',
    text: '#111113',
    'text-2': '#52525b',
    'text-3': '#6b6b73',
    accent: '#111113',
    'accent-soft': '#0a0a0c0f',
    'accent-ring': '#0a0a0c29',
    primary: '#111113',
    'primary-foreground': '#ffffff',
    'selection-bar': '#111113',
  },
  status: {
    success: { text: '#166534', soft: '#e8f5ec' },
    warning: { text: '#854d0e', soft: '#fbf3dc' },
    neutral: { text: '#52525b', soft: '#f0f0f2' },
    danger: { text: '#b91c1c', soft: '#fdeaea' },
  },
  syntax: { keyword: '#5b21b6', string: '#166534', number: '#9a3412', function: '#1d4ed8' },
  grid: {
    'row-alt': '#0a0a0c05',
    'row-hover': '#0a0a0c09',
    dirty: '#ca8a0433',
    inserted: '#16a34a26',
    deleted: '#dc262626',
  },
  shadow: '#0a0a0c1f',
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
      color: '#dc2626',
      foreground: '#ffffff',
      soft: '#dc262612',
      border: '#dc262647',
      text: '#b91c1c',
    },
  },
});

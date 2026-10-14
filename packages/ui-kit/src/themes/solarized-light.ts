import { ladderTheme } from './ladder';

// Solarized light, from the Solarized palette. MIT licence, https://github.com/altercation/solarized:
// Copyright (c) 2011 Ethan Schoonover
// On the design language's ladder (DL3, §2.2) around base3, the editor background. Accent tones are darkened where text
// needs 4.5:1 (WCAG AA); environment colours are ours.
export const solarizedLight = ladderTheme({
  id: 'solarized-light',
  name: 'Solarized light',
  kind: 'light',
  ladder: {
    frame: '#eee8d5',
    'surface-1': '#f6efdc',
    'surface-2': '#fdf6e3',
    'surface-3': '#e6dfc9',
    line: '#0736421a',
    'line-strong': '#07364229',
    'line-faint': '#0736420f',
    text: '#073642',
    'text-2': '#4f656c',
    'text-3': '#52666d',
    accent: '#005a8f',
    'accent-soft': '#268bd21a',
    'accent-ring': '#268bd24d',
    primary: '#0074b9',
    'primary-foreground': '#fdf6e3',
    'selection-bar': '#0074b9',
  },
  status: {
    success: { text: '#5f7000', soft: '#8599001f' },
    warning: { text: '#7a5600', soft: '#b589001f' },
    neutral: { text: '#4f656c', soft: '#93a1a129' },
    danger: { text: '#c42b28', soft: '#dc322f1a' },
  },
  syntax: { keyword: '#596a00', string: '#006f68', number: '#b53500', function: '#0066aa' },
  grid: {
    'row-alt': '#f7f0dc',
    'row-hover': '#0736420a',
    dirty: '#b5890040',
    inserted: '#85990033',
    deleted: '#dc322f33',
  },
  shadow: '#0736421f',
  env: {
    local: {
      color: '#586e75',
      foreground: '#ffffff',
      soft: '#586e7514',
      border: '#586e7547',
      text: '#4f656c',
    },
    development: {
      color: '#5f7000',
      foreground: '#ffffff',
      soft: '#5f700014',
      border: '#5f700047',
      text: '#4d5c00',
    },
    testing: {
      color: '#0074b9',
      foreground: '#ffffff',
      soft: '#0074b914',
      border: '#0074b947',
      text: '#00629d',
    },
    staging: {
      color: '#b03d09',
      foreground: '#ffffff',
      soft: '#b03d0914',
      border: '#b03d0947',
      text: '#963307',
    },
    production: {
      color: '#c42b28',
      foreground: '#ffffff',
      soft: '#c42b2814',
      border: '#c42b2847',
      text: '#a52320',
    },
  },
});

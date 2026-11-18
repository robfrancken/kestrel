import { ladderTheme } from './ladder';

// Solarized dark, from the Solarized palette. MIT licence, https://github.com/altercation/solarized:
// Copyright (c) 2011 Ethan Schoonover
// On the design language's ladder (DL3, §2.2) around base03, the editor background. Text and accent tones are
// lightened where they need 4.5:1 (WCAG AA); environment colours are ours.
export const solarizedDark = ladderTheme({
  id: 'solarized-dark',
  name: 'Solarized dark',
  kind: 'dark',
  ladder: {
    frame: '#00212b',
    'surface-1': '#002631',
    'surface-2': '#002b36',
    'surface-3': '#073642',
    line: '#93a1a11f',
    'line-strong': '#93a1a12e',
    'line-faint': '#93a1a112',
    text: '#b4c0c0',
    'text-2': '#a3b1b1',
    'text-3': '#8fa3a8',
    accent: '#5aaef0',
    'accent-soft': '#268bd22e',
    'accent-ring': '#268bd266',
    primary: '#3496de',
    'primary-foreground': '#002b36',
    'selection-bar': '#3496de',
  },
  status: {
    success: { text: '#9cb10d', soft: '#85990024' },
    warning: { text: '#cb9f28', soft: '#b5890024' },
    neutral: { text: '#a3b1b1', soft: '#93a1a124' },
    danger: { text: '#fe6e62', soft: '#dc322f29' },
  },
  syntax: { keyword: '#8da218', string: '#34a99f', number: '#fd5ea5', function: '#4ba4e9' },
  grid: {
    'row-alt': '#01303c',
    'row-hover': '#073642',
    dirty: '#b5890040',
    inserted: '#85990033',
    deleted: '#dc322f40',
  },
  shadow: '#00000099',
  env: {
    local: {
      color: '#839496',
      foreground: '#002b36',
      soft: '#8394961f',
      border: '#83949652',
      text: '#a3b1b1',
    },
    development: {
      color: '#859900',
      foreground: '#002b36',
      soft: '#8599001f',
      border: '#85990052',
      text: '#a2b81a',
    },
    testing: {
      color: '#3496de',
      foreground: '#002b36',
      soft: '#3496de1f',
      border: '#3496de52',
      text: '#6cb4ea',
    },
    staging: {
      color: '#cb4b16',
      foreground: '#ffffff',
      soft: '#cb4b161f',
      border: '#cb4b1652',
      text: '#f07a45',
    },
    production: {
      color: '#dc322f',
      foreground: '#ffffff',
      soft: '#dc322f1f',
      border: '#dc322f52',
      text: '#ff7a70',
    },
  },
});

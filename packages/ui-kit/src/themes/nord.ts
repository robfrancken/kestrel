import { ladderTheme } from './ladder';

// Nord, from the Nord palette. MIT licence, https://github.com/nordtheme/nord:
// Copyright (c) 2016-present Sven Greb <development@svengreb.de> (https://www.svengreb.de)
// On the design language's ladder (DL3, §2.2) around nord0, the editor background. Some tones are lightened from Nord's
// so text and badges meet 4.5:1 (WCAG AA); environment colours are ours.
export const nord = ladderTheme({
  id: 'nord',
  name: 'Nord',
  kind: 'dark',
  ladder: {
    frame: '#272c36',
    'surface-1': '#2b303b',
    'surface-2': '#2e3440',
    'surface-3': '#3b4252',
    line: '#eceff414',
    'line-strong': '#eceff421',
    'line-faint': '#eceff40d',
    text: '#eceff4',
    'text-2': '#c0c8d4',
    'text-3': '#a8b3c4',
    accent: '#88c0d0',
    'accent-soft': '#88c0d024',
    'accent-ring': '#88c0d052',
    primary: '#88c0d0',
    'primary-foreground': '#2e3440',
    'selection-bar': '#88c0d0',
  },
  status: {
    success: { text: '#acc497', soft: '#a3be8c1c' },
    warning: { text: '#ebcb8b', soft: '#ebcb8b24' },
    neutral: { text: '#d8dee9', soft: '#d8dee91a' },
    danger: { text: '#f89aa0', soft: '#bf616a24' },
  },
  syntax: { keyword: '#92b2d2', string: '#a3be8c', number: '#c9a3c2', function: '#88c0d0' },
  grid: {
    'row-alt': '#323846',
    'row-hover': '#3b4252',
    dirty: '#ebcb8b33',
    inserted: '#a3be8c33',
    deleted: '#bf616a40',
  },
  shadow: '#00000080',
  env: {
    local: {
      color: '#d8dee9',
      foreground: '#2e3440',
      soft: '#d8dee91f',
      border: '#d8dee952',
      text: '#e5e9f0',
    },
    development: {
      color: '#a3be8c',
      foreground: '#2e3440',
      soft: '#a3be8c1f',
      border: '#a3be8c52',
      text: '#b9cfa6',
    },
    testing: {
      color: '#81a1c1',
      foreground: '#2e3440',
      soft: '#81a1c11f',
      border: '#81a1c152',
      text: '#a3bdd8',
    },
    staging: {
      color: '#d58c74',
      foreground: '#2e3440',
      soft: '#d58c741f',
      border: '#d58c7452',
      text: '#e4a993',
    },
    production: {
      color: '#e6848c',
      foreground: '#2e3440',
      soft: '#e6848c1f',
      border: '#e6848c52',
      text: '#f0959d',
    },
  },
});

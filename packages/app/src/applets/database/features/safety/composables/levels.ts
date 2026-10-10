import type { EnvironmentTag, SafeModeLevel, Settings } from '@suite/contracts';

// Safe-mode levels from least to most protective (spec 01 §4.5).

export const LEVELS: readonly SafeModeLevel[] = [
  'off',
  'confirmDestructive',
  'confirmWrites',
  'confirmAll',
  'readOnly',
];

export const levelKey = (level: SafeModeLevel): string => `safety.level.${level}`;

/** The level a connection's `safeMode` stands for: its own, or the default for its environment. */
export function effectiveLevel(
  safeMode: SafeModeLevel | 'default',
  environment: EnvironmentTag,
  defaults: Settings['safety.defaultLevels'],
): SafeModeLevel {
  return safeMode === 'default' ? defaults[environment] : safeMode;
}

export const isLowering = (from: SafeModeLevel, to: SafeModeLevel): boolean =>
  LEVELS.indexOf(to) < LEVELS.indexOf(from);

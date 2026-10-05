import { withBrand } from '@suite/brand';

import en from './locales/en.json';

// User-facing text the main process shows itself (the fatal screen). Native menus use Electron roles, which the OS
// translates.

export type StringKey = keyof typeof en;

export function t(key: StringKey, values: Record<string, string | number> = {}): string {
  let text = withBrand(en[key]);
  for (const [name, value] of Object.entries(values)) text = text.replaceAll(`{${name}}`, String(value));
  return text;
}

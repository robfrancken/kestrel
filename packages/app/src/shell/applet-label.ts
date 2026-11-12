import { appletDescriptor, type BrandAppletId } from '@suite/brand';

import { brandAppletName } from '#app/shared/applet-name';
import type { AppletDefinition } from './types';

/** An applet's name and what it is for, as the sidebar and the title bar show them. */
export interface AppletLabel {
  name: string;
  /** null for an applet brand.json doesn't list (a test's own). */
  descriptor: string | null;
  /** The name is brand.json's, never translated (WP 5.22). */
  isName: boolean;
}

/** The applet's name and descriptor from brand.json; an applet it doesn't list (a test's) has only its title. */
export function appletLabel(applet: AppletDefinition, t: (key: string) => string): AppletLabel {
  const name = brandAppletName(applet.id);
  if (name === null) return { name: t(applet.title), descriptor: null, isName: false };
  return { name, descriptor: appletDescriptor(applet.id as BrandAppletId), isName: true };
}

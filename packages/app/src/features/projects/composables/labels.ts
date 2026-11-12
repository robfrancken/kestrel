import { brandAppletName } from '#app/shared/applet-name';

// Names for what links point at: an applet's display name from @suite/brand; 'shared' (Servers) has its own.

export function appletLabel(applet: string, t: (key: string) => string): string {
  if (applet === 'shared') return t('projects.overview.shared');
  return brandAppletName(applet) ?? applet;
}

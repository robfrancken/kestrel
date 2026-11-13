import { TONE_COLOR, type StatusTone } from '#ui-kit/common/status-line/tones';

// The applet accents (UI design pass, principle 8): one colour per applet, only for its icon tiles, its charts and its
// selected sidebar icon. styles.css declares them as --applet-<id>, in light and dark.

/** The applets that have an accent: the permanent applet ids. */
export const ACCENTED_APPLETS = ['database', 'code', 'sites', 'review', 'deploy'] as const;
export type AccentedApplet = (typeof ACCENTED_APPLETS)[number];

const isAccented = (id: string): id is AccentedApplet => (ACCENTED_APPLETS as readonly string[]).includes(id);

/** An applet's accent as a CSS value (`var(--applet-database)`); grey for an id without one. */
export function appletAccent(id: string): string {
  return isAccented(id) ? `var(--applet-${id})` : TONE_COLOR.neutral;
}

/** What colours a v2 part: an applet's accent, else a status tone, else grey. */
export interface PartColor {
  applet?: string;
  tone?: StatusTone;
}

/** The CSS colour of a part coloured by `color`. */
export function partColor({ applet, tone }: PartColor): string {
  if (applet !== undefined) return appletAccent(applet);
  return TONE_COLOR[tone ?? 'neutral'];
}

/**
 * A status tone: the status colours of the theme, blue for information, and grey for everything that is merely so. The
 * status line, the status badge, the icon tile, the ring and the sparkline (UI design pass §1b) all draw from it.
 */
export type StatusTone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';

/** Each tone's colour, as a CSS value, for parts that colour an SVG or mix a tint from it. */
export const TONE_COLOR: Readonly<Record<StatusTone, string>> = {
  neutral: 'var(--muted-foreground)',
  success: 'var(--success)',
  warning: 'var(--warning)',
  danger: 'var(--danger)',
  info: 'var(--info)',
};

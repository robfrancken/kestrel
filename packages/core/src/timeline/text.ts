// Plain text for the timeline and notifications (suite principles §6, §7): bounded, and one line where a summary
// must be.

/** At most `max` characters, ending in an ellipsis when cut. */
export function clampText(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** The longest timeline summary (TimelineEventSchema). */
export const SUMMARY_MAX = 500;

/** A timeline summary: line breaks and other control characters become spaces, then at most SUMMARY_MAX. */
export function summaryLine(text: string): string {
  // eslint-disable-next-line no-control-regex
  return clampText(text.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim(), SUMMARY_MAX);
}

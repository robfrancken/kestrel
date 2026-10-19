// When something happened, as a date and a time (spec 03 §11: dates are formatted with Intl), the same wherever the app
// shows one: History, the timeline, Settings → Network. The locale is the one the app runs under (Intl's default, the
// system's), not the English of the interface text, so dates read the way the user's region writes them.

const DATE_TIME = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function formatDateTime(iso: string): string {
  return DATE_TIME.format(new Date(iso));
}

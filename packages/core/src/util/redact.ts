// Secrets out of text the user sees (WP 5.13, shared with WP 5.11): each value of four characters or more becomes
// [redacted]. Shorter ones are left, as replacing them would garble the message more than it hides. The longest go
// first, so a value inside another is never left half replaced.

export const REDACTED = '[redacted]';
const MIN_LENGTH = 4;

export function redactTexts(text: string, values: readonly string[]): string {
  let redacted = text;
  const longestFirst = [...new Set(values)]
    .filter((v) => v.length >= MIN_LENGTH)
    .sort((a, b) => b.length - a.length);
  for (const value of longestFirst) redacted = redacted.replaceAll(value, REDACTED);
  return redacted;
}

// What the timer areas read of a systemd unit's state (deploy Phase 4 plan §3.4, §3.5): `systemctl show
// --timestamp=unix` prints a time as `@<seconds>`, and nothing for one that hasn't happened.

/** systemd's `@<seconds>` as an ISO time; null for anything else (never run, or no next run). */
export function unixTime(value: string): string | null {
  const seconds = /^@(\d{1,12})$/.exec(value)?.[1];
  return seconds === undefined ? null : new Date(Number(seconds) * 1000).toISOString();
}

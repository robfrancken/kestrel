// External driver protocol versions (WP 5.1 §3.2.1, docs/protocols/external-driver.md). A version is `<major>.<minor>`;
// a minor adds only what an older peer can do without. The host offers its own version in `initialize`; the driver
// answers the newest version it speaks that isn't newer, and both sides then send only that version's messages.

/** The version this host speaks. */
export const EXTERNAL_DRIVER_PROTOCOL_VERSION = '1.0';

/** `<major>.<minor>`, each at most three digits, without leading zeros. */
export const PROTOCOL_VERSION_PATTERN = /^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/;

function parse(version: string): { major: number; minor: number } | null {
  const match = PROTOCOL_VERSION_PATTERN.exec(version);
  return match ? { major: Number(match[1]), minor: Number(match[2]) } : null;
}

/** Whether a manifest's `protocol` has this host's major: discovery lists any other driver unavailable. */
export function protocolCompatible(version: string): boolean {
  const own = parse(EXTERNAL_DRIVER_PROTOCOL_VERSION);
  const theirs = parse(version);
  return own !== null && theirs !== null && theirs.major === own.major;
}

/**
 * The version a session speaks: the driver's `answer` when it has the host's major and a minor at or below the
 * host's, else null, and the handshake fails.
 */
export function negotiateProtocol(host: string, answer: string): string | null {
  const ours = parse(host);
  const theirs = parse(answer);
  if (ours === null || theirs === null) return null;
  return theirs.major === ours.major && theirs.minor <= ours.minor ? answer : null;
}

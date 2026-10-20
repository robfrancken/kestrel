/**
 * The contract's semver (spec 02 §12). Additive changes bump the minor version; breaking changes bump the major
 * version, and a client and server with different majors refuse to talk (spec 02 §4.2).
 */
export const CONTRACT_VERSION = '2.17.0';

/** The major version of a semver string, or null if it isn't one. */
export function contractMajor(version: string): number | null {
  const match = /^(\d+)\.\d+\.\d+/.exec(version);
  return match?.[1] === undefined ? null : Number(match[1]);
}

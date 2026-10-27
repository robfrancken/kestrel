import type { Site, SystemChange, SystemChangeKind, SystemPreview } from '@suite/contracts';

// The System integration panel's rules (local sites Phase 3 plan §3.2), as plain functions of the contract's values.

/** The rows in the panel's order: names, HTTPS, ports. Undo everything goes the other way. */
export const SYSTEM_KINDS: readonly SystemChangeKind[] = ['testNames', 'caTrust', 'lowPorts'];

/**
 * What the row offers: Turn on while off, Undo while on or changed outside. Ports where they need no system change
 * (macOS and Windows: §3.2.4) are a toggle.
 */
export function rowAction(change: SystemChange): 'apply' | 'undo' | 'toggle' {
  if (change.kind === 'lowPorts' && !change.available) return 'toggle';
  return change.state === 'off' ? 'apply' : 'undo';
}

/**
 * How the row's state reads: a change on with a problem (a Turn on that stopped part way, recorded so Undo removes
 * it: security review of #348, B3) reads as on, with a problem, and still offers Undo.
 */
export const rowState = (change: SystemChange): 'off' | 'on' | 'onProblem' | 'drifted' =>
  change.state === 'on' && change.problem !== null ? 'onProblem' : change.state;

export type RowNote = 'systemWide' | 'nssNone' | 'handRemoval';

/**
 * What a row says beside its state (security review of #348): Linux's ports setting is system-wide; a CA on Linux that
 * no browser database took (`nss: 0`: no certutil, or no browser profile yet); and on macOS and Windows a certificate
 * removed by hand isn't noticed, as only Linux's trust is read back.
 */
export function rowNotes(change: SystemChange): RowNote[] {
  if (change.kind === 'lowPorts') return change.mechanism === 'sysctl' ? ['systemWide'] : [];
  if (change.kind !== 'caTrust' || change.state === 'off') return [];
  if (change.mechanism === 'userKeychain' || change.mechanism === 'userRootStore') return ['handRemoval'];
  return change.detail.nss === 0 ? ['nssNone'] : [];
}

/** Undo everything (§3.2.1, "Leaving"): each change that is on, ports first, then the CA, then names. */
export function undoOrder(changes: readonly SystemChange[]): SystemChangeKind[] {
  return [...SYSTEM_KINDS].reverse().filter((kind) => {
    const change = changes.find((c) => c.kind === kind);
    return change !== undefined && change.state !== 'off' && rowAction(change) === 'undo';
  });
}

/**
 * The main site's `.test` name the hosts block doesn't hold yet (§3.2.2: hosts files take main sites only, and a new
 * site waits for Update hosts file), or null.
 */
export function hostsMissing(site: Site, change: SystemChange | undefined): string | null {
  if (change?.state !== 'on' || change.mechanism !== 'hostsBlock' || site.branch !== null) return null;
  const name = `${site.slug}.test`;
  return (change.detail.names ?? []).includes(name) ? null : name;
}

/** A certificate fingerprint as people compare it: its first 16 hex digits, upper case, in groups of four. */
export const fingerprintText = (hex: string): string =>
  (
    hex
      .slice(0, 16)
      .toUpperCase()
      .match(/.{1,4}/g) ?? []
  ).join(' ');

/** A SHA-1 as Windows shows a certificate's thumbprint: upper case, in groups of eight. */
export const thumbprintText = (hex: string): string => (hex.toUpperCase().match(/.{1,8}/g) ?? []).join(' ');

const PEM = /-----BEGIN CERTIFICATE-----([A-Za-z0-9+/=\s]+)-----END CERTIFICATE-----/;

/** The DER of the first PEM certificate in `text`, or null without a readable one. */
function derOf(text: string): Uint8Array<ArrayBuffer> | null {
  const body = PEM.exec(text)?.[1];
  if (body === undefined) return null;
  try {
    return Uint8Array.from(atob(body.replace(/\s/g, '')), (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

const hexOf = (digest: ArrayBuffer): string =>
  [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');

/**
 * The SHA-256 and SHA-1 (lowercase hex) of the certificate a preview writes (HTTPS's Turn on writes the root for the
 * OS's tools), or null when it writes none. Windows' prompt names the root by its SHA-1, so the dialog shows both.
 */
export async function certificateIds(
  preview: SystemPreview,
): Promise<{ sha256: string; sha1: string } | null> {
  for (const step of preview.steps) {
    const der = step.action === 'writeFile' || step.action === 'replaceFile' ? derOf(step.content) : null;
    if (der === null) continue;
    const [sha256, sha1] = await Promise.all([
      crypto.subtle.digest('SHA-256', der),
      crypto.subtle.digest('SHA-1', der),
    ]);
    return { sha256: hexOf(sha256), sha1: hexOf(sha1) };
  }
  return null;
}

import { brand } from '@suite/brand';
import {
  suiteError,
  type SystemChange,
  type SystemChangeKind,
  type SystemMechanism,
  type SystemPreview,
  type SystemStep,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { sha256Hex } from '#mock-core/runtime/hash';
import { requireApproval } from '#mock-core/runtime/protection';
import type { MockState } from '#mock-core/runtime/state';
import { phase3Of } from './phase3-state';
import { broadcastChanged, sitesOf } from './store';

// System integration in the mock (local sites design §7.3, Phase 3 plan §3.2). The mock shows every path the UI has:
// `.test` names through macOS's resolver file, the CA in the login keychain, and Linux's low ports with no way to ask
// for admin, so that row's preview is the manual script and Check turns it on. Apply and undo bind to the preview's
// hash, ask the provision rung, and tell every window.

const MECHANISMS: Record<SystemChangeKind, SystemMechanism> = {
  testNames: 'resolverFile',
  caTrust: 'userKeychain',
  lowPorts: 'sysctl',
};

/** The local CA's root, a test certificate made by the core's own code, so the UI can read it as a real one. */
const ROOT_PEM = `-----BEGIN CERTIFICATE-----
MIIB8jCCAZigAwIBAgIQONVovMSXQobWiteE8wM1ZDAKBggqhkjOPQQDAjArMSkw
JwYDVQQDDCBUZXN0IGxvY2FsIHNpdGVzIENBIChkZXZAbGFwdG9wKTAeFw0yNjEw
MjcyMzAwMDBaFw0zNjEwMjgwMDAwMDBaMCsxKTAnBgNVBAMMIFRlc3QgbG9jYWwg
c2l0ZXMgQ0EgKGRldkBsYXB0b3ApMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE
ZbBR/euGYqkrIfXihx3rhP+h76/BTTkbE83emCtlxKkeWRbVAQ5ndIITNchX/Ae9
WK0Q2pf22Swd6mpPdGSkV6OBnTCBmjASBgNVHRMBAf8ECDAGAQH/AgEBMA4GA1Ud
DwEB/wQEAwIBBjBVBgNVHR4BAf8ESzBJoBUwBoIEdGVzdDALgglsb2NhbGhvc3Sh
MDAKhwgAAAAAAAAAADAihyAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
ADAdBgNVHQ4EFgQUydYtJYwIi8Q+3AHHSQQMGpoWb6MwCgYIKoZIzj0EAwIDSAAw
RQIhAMoo4XIQjGSDmF2LilGrCh2QcIqcqtasC+5QIIDtN0syAiBZExfpW/78rMCC
fIApfGAO6jlosN8jPSIAYm70sZiOZA==
-----END CERTIFICATE-----
`;
/** The root's SHA-256 (what the row shows) and SHA-1 (what `security` and certutil name it by). */
const FINGERPRINT = 'a3fde66610b6db6da4f3cdf4fcfbff23c14a6211f081db19f9759e889a5a99fe';
const SHA1 = '6DE99325B192899E40D24F3467A0EF9EE860DC75';
const SECURITY = '/usr/bin/security';
const DROP_IN = `/etc/sysctl.d/60-${brand.executableName}-sites-ports.conf`;
const KEYCHAIN = '/Users/dev/Library/Keychains/login.keychain-db';
const CA_FILE = `/Users/dev/Library/Application Support/${brand.name}/sites/ca-${FINGERPRINT}.pem`;

const resolverText = (port: number): string =>
  `# Added by ${brand.name} for .test names. Undo it in ${brand.name}: System integration.\nnameserver 127.0.0.1\nport ${port}\n`;
const SYSCTL_TEXT = 'net.ipv4.ip_unprivileged_port_start = 80\n';

function stepsOf(mock: MockState, kind: SystemChangeKind, undo: boolean, expect: string): SystemStep[] {
  switch (kind) {
    case 'testNames':
      return undo
        ? [{ action: 'removeFile', path: '/etc/resolver/test', expectSha256: expect, admin: true }]
        : [
            {
              action: 'writeFile',
              path: '/etc/resolver/test',
              content: resolverText(mock.settings['sites.dnsPort']),
              admin: true,
            },
          ];
    // As the core on macOS: the root written for `security`, trusted for TLS only, then the copy removed; Undo deletes
    // it and its trust settings by SHA-1.
    case 'caTrust':
      return undo
        ? [
            {
              action: 'run',
              argv: [SECURITY, 'delete-certificate', '-t', '-Z', SHA1, KEYCHAIN],
              admin: false,
            },
          ]
        : [
            { action: 'writeFile', path: CA_FILE, content: ROOT_PEM, admin: false },
            {
              action: 'run',
              argv: [SECURITY, 'add-trusted-cert', '-r', 'trustRoot', '-p', 'ssl', '-k', KEYCHAIN, CA_FILE],
              admin: false,
            },
            { action: 'removeFile', path: CA_FILE, expectSha256: expect, admin: false },
          ];
    case 'lowPorts':
      return undo
        ? [
            { action: 'removeFile', path: DROP_IN, expectSha256: expect, admin: true },
            {
              action: 'run',
              argv: ['sysctl', '-w', 'net.ipv4.ip_unprivileged_port_start=1024'],
              admin: true,
            },
          ]
        : [
            { action: 'writeFile', path: DROP_IN, content: SYSCTL_TEXT, admin: true },
            { action: 'run', argv: ['sysctl', '-w', 'net.ipv4.ip_unprivileged_port_start=80'], admin: true },
          ];
  }
}

/** The script the user runs with sudo where {brand} can't ask for admin (the mock's low ports). */
function manualScript(steps: SystemStep[]): string {
  const lines = steps.map((step) => {
    if (step.action === 'run') return step.argv.join(' ');
    if (step.action === 'removeFile') return `rm -f '${step.path}'`;
    return `printf '%s' '${step.content.replaceAll("'", `'\\''`)}' > '${step.path}'`;
  });
  return ['#!/bin/sh', 'set -e', ...lines, ''].join('\n');
}

export async function previewChange(
  mock: MockState,
  kind: SystemChangeKind,
  undo: boolean,
): Promise<SystemPreview> {
  const written =
    kind === 'testNames'
      ? resolverText(mock.settings['sites.dnsPort'])
      : kind === 'caTrust'
        ? ROOT_PEM
        : SYSCTL_TEXT;
  const steps = stepsOf(mock, kind, undo, await sha256Hex(written));
  const mechanism = MECHANISMS[kind];
  const manual = kind === 'lowPorts';
  return {
    previewHash: await sha256Hex(JSON.stringify({ kind, undo, mechanism, steps })),
    kind,
    undo,
    mechanism,
    steps,
    manual,
    script: manual ? manualScript(steps) : null,
  };
}

export function listChanges(mock: MockState): SystemChange[] {
  const store = phase3Of(mock);
  const names = [...sitesOf(mock).records.values()]
    .filter((record) => record.branch === null)
    .map((record) => `${record.slug}.test`);
  return (['testNames', 'caTrust', 'lowPorts'] as const).map((kind) => {
    const on = store.system.get(kind);
    return {
      kind,
      available: true,
      state: on ? 'on' : 'off',
      mechanism: MECHANISMS[kind],
      appliedAt: on?.appliedAt ?? null,
      problem: null,
      detail:
        kind === 'testNames' && on
          ? { names }
          : kind === 'caTrust'
            ? on
              ? { fingerprint: FINGERPRINT }
              : {}
            : kind === 'lowPorts'
              ? { manual: true }
              : {},
    };
  });
}

const changeOf = (mock: MockState, kind: SystemChangeKind): SystemChange =>
  listChanges(mock).find((change) => change.kind === kind) as SystemChange;

function announce(mock: MockState, kind: SystemChangeKind): void {
  mock.events.broadcast('sites.system.changed', { kind });
  // Names and HTTPS change every site's URL.
  for (const siteId of sitesOf(mock).records.keys()) broadcastChanged(mock, siteId, 'updated');
}

async function change(
  mock: MockState,
  kind: SystemChangeKind,
  undo: boolean,
  previewHash: string,
  origin: OriginPort,
  signal: AbortSignal,
): Promise<SystemChange> {
  const preview = await previewChange(mock, kind, undo);
  if (preview.previewHash !== previewHash)
    throw suiteError('PREVIEW_REQUIRED', 'The change differs from the preview. Review it again.', {
      data: { reason: 'mismatch' },
    });
  if (preview.manual) return { ...changeOf(mock, kind), problem: 'noElevation' };
  await requireApproval(
    mock,
    {
      applet: 'sites',
      riskClass: 'provision',
      target: kind,
      context: { tag: 'local', name: brand.name },
      summary: undo ? `Undo ${kind}` : `Turn on ${kind}`,
    },
    origin,
    signal,
  );
  if (undo) phase3Of(mock).system.delete(kind);
  else phase3Of(mock).system.set(kind, { appliedAt: mock.now().toISOString() });
  announce(mock, kind);
  return changeOf(mock, kind);
}

export const applyChange = (
  mock: MockState,
  kind: SystemChangeKind,
  previewHash: string,
  origin: OriginPort,
  signal: AbortSignal,
) => change(mock, kind, false, previewHash, origin, signal);

export const undoChange = (
  mock: MockState,
  kind: SystemChangeKind,
  previewHash: string,
  origin: OriginPort,
  signal: AbortSignal,
) => change(mock, kind, true, previewHash, origin, signal);

/**
 * Check after the manual script: the change named by the preview the user ran is recorded as on (the apply script) or
 * off (the undo script). Pressing it again changes nothing; a preview that no longer matches is PREVIEW_REQUIRED.
 */
export async function checkChange(
  mock: MockState,
  kind: SystemChangeKind,
  previewHash: string,
): Promise<SystemChange> {
  const store = phase3Of(mock);
  const [apply, undo] = await Promise.all([
    previewChange(mock, kind, false),
    previewChange(mock, kind, true),
  ]);
  if (previewHash !== apply.previewHash && previewHash !== undo.previewHash)
    throw suiteError('PREVIEW_REQUIRED', 'The script differs from the preview. Review it again.', {
      data: { reason: 'mismatch' },
    });
  const on = previewHash === apply.previewHash;
  if (on !== store.system.has(kind)) {
    if (on) store.system.set(kind, { appliedAt: mock.now().toISOString() });
    else store.system.delete(kind);
    announce(mock, kind);
  }
  return changeOf(mock, kind);
}

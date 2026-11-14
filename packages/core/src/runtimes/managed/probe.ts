import type { ManagedRuntimeKind } from '@suite/contracts';

import { execFile } from '#core/util/host';
import { windowsSystemProgram } from '#core/util/which';

import { childEnv } from '../env';
import { InstallError } from './errors';
import type { ManifestEntry } from './manifest';

// Before a runtime counts as installed (sites Phase 3 plan §3.1.3 steps 4 and 6): on Windows, the Authenticode signer
// where upstream signs; everywhere, the binary runs and prints the manifest's version. A build for a newer CPU dies of
// SIGILL, and a Linux build missing a shared library says which one: both are named problems, not a crash.

export interface ProbeResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

export interface ProbeOptions {
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
}

export type ProbeRunner = (
  file: string,
  args: readonly string[],
  options: ProbeOptions,
) => Promise<ProbeResult>;

const PROBE_TIMEOUT_MS = 10_000;
const SIGNER_TIMEOUT_MS = 15_000;

/** Runs a program with argv only (no shell) and the signal it died of; never rejects. */
export const runProbe: ProbeRunner = (file, args, options) =>
  new Promise((resolve) => {
    execFile(
      file,
      args,
      { env: options.env, timeout: options.timeoutMs, windowsHide: true, maxBuffer: 64 * 1024 },
      (error, stdout, stderr) => {
        const failure = error as (NodeJS.ErrnoException & { signal?: NodeJS.Signals | null }) | null;
        resolve({
          code: failure ? (typeof failure.code === 'number' ? failure.code : null) : 0,
          signal: failure?.signal ?? null,
          stdout: String(stdout),
          stderr: String(stderr),
        });
      },
    );
  });

/** What each kind prints its version with. */
export const PROBE_ARGS: Readonly<Record<ManagedRuntimeKind, readonly string[]>> = {
  php: ['-r', 'echo PHP_VERSION;'],
  node: ['--version'],
  mysql: ['--version'],
  mariadb: ['--version'],
  postgres: ['--version'],
  redis: ['--version'],
  // Without the flag `mailpit version` asks GitHub for the latest release, so it fails offline.
  mailpit: ['version', '--no-release-check'],
  cloudflared: ['--version'],
  s3: ['--version'],
};

const MISSING_LIBRARY = /error while loading shared libraries: (lib[\w.+-]{1,120}):/;

export async function probeRuntime(entry: ManifestEntry, bin: string, run: ProbeRunner): Promise<void> {
  const result = await run(bin, PROBE_ARGS[entry.kind], { env: childEnv(), timeoutMs: PROBE_TIMEOUT_MS });
  if (result.signal === 'SIGILL')
    throw new InstallError(
      'cpuUnsupported',
      `${entry.kind} ${entry.version} needs a newer processor than this one`,
    );
  const library = MISSING_LIBRARY.exec(result.stderr)?.[1];
  if (library !== undefined)
    throw new InstallError('missingLibrary', `${entry.kind} ${entry.version} needs ${library}`, library);
  if (result.code !== 0 || !result.stdout.includes(entry.version))
    throw new InstallError('probeFailed', `${entry.kind} ${entry.version} didn’t start as expected`);
}

// The path reaches PowerShell in an environment variable, never in the command text.
const SIGNER_SCRIPT =
  '$s = Get-AuthenticodeSignature -LiteralPath $env:SIG_PATH; "$($s.Status)|$($s.SignerCertificate.Subject)"';

/** The O= of an X.500 subject such as `CN=Node.js, O=OpenJS Foundation, C=US`. */
function organisationOf(subject: string): string | null {
  for (const part of subject.split(/,\s*(?=[A-Za-z]+=)/)) {
    const [name, ...value] = part.split('=');
    if (name?.trim() === 'O') return value.join('=').trim().replace(/^"|"$/g, '');
  }
  return null;
}

/** Windows: `file` must carry a valid Authenticode signature from `signer`. */
export async function checkSigner(file: string, signer: string, run: ProbeRunner): Promise<void> {
  // Windows' own PowerShell by its full path: a powershell.exe earlier on PATH never runs instead.
  const powershell = windowsSystemProgram('WindowsPowerShell\\v1.0\\powershell.exe');
  const result = await run(powershell, ['-NoProfile', '-NonInteractive', '-Command', SIGNER_SCRIPT], {
    env: { ...childEnv(), SIG_PATH: file },
    timeoutMs: SIGNER_TIMEOUT_MS,
  });
  const [status, subject = ''] = (result.stdout.split(/\r?\n/)[0] ?? '').split('|', 2);
  if (result.code !== 0 || status !== 'Valid' || organisationOf(subject) !== signer)
    throw new InstallError('signatureInvalid', `The download isn’t signed by ${signer}`);
}

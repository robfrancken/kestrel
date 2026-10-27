import path from 'node:path';

import { brand } from '@suite/brand';
import { suiteError, type SystemProblem, type SystemStep } from '@suite/contracts';

import { applescriptString, powershellQuote, shellQuote } from '#core/util/shell-quote';
import { windowsSystemProgram } from '#core/util/which';

// Running a system change's admin steps (sites Phase 3 plan §3.2.1): one script per change, so one OS prompt, from a
// fixed template per OS. Every path must be on the change's allowed list and every command word must pass a strict
// pattern; then one function quotes each value for the script's language. File contents travel as base64 and are
// decoded by the script. replaceFile and removeFile compare the file's SHA-256 inside the script first and exit 3 when
// it changed. The OS asks for the password in its own dialog: {brand} never sees one.

/** Why a system change stopped, as the contract names it. */
export class SystemChangeError extends Error {
  constructor(
    readonly problem: SystemProblem,
    message: string,
  ) {
    super(message);
    this.name = 'SystemChangeError';
  }
}

/** A path or a command word: letters, digits, spaces and `. _ : / \ @ + = , -`, nothing a shell would read. */
const SAFE_TEXT = /^[A-Za-z0-9 ._:/\\@+=,-]+$/;
const SHA256 = /^[0-9a-f]{64}$/;

export const isSafeText = (value: string): boolean => SAFE_TEXT.test(value);
export const isPort = (value: number): boolean => Number.isInteger(value) && value >= 1 && value <= 65_535;
export const isFingerprint = (value: string): boolean => /^[0-9a-f]{40,64}$/.test(value);

/** The exit code a script gives when a file changed since the preview. */
const CHANGED_OUTSIDE = 3;
/** Linux's polkit front end, where every distribution installs it. */
const PKEXEC = '/usr/bin/pkexec';
/** Windows passes a command line of at most 32,767 characters, the encoded script included. */
const MAX_ENCODED = 30_000;

export type ElevationOutcome = 'done' | 'cancelled' | 'manual' | 'changedOutside' | 'failed';
export interface ElevationResult {
  code: number | null;
  stderr: string;
  /** The program isn't installed. */
  missing: boolean;
}
export type ElevationRunner = (file: string, args: readonly string[]) => Promise<ElevationResult>;

const invalid = () => suiteError('INTERNAL', 'A system change step failed its checks');

function checkStep(step: SystemStep, allowed: ReadonlySet<string>): void {
  if (step.action === 'run') {
    if (step.argv.length === 0 || !step.argv.every(isSafeText)) throw invalid();
    return;
  }
  if (!allowed.has(step.path) || !isSafeText(step.path)) throw invalid();
  if (step.action !== 'writeFile' && !SHA256.test(step.expectSha256)) throw invalid();
}

const base64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64');

function posixScript(steps: readonly SystemStep[], platform: NodeJS.Platform): string {
  const decode = platform === 'darwin' ? 'base64 -D' : 'base64 -d';
  const hash = platform === 'darwin' ? 'shasum -a 256' : 'sha256sum';
  const digest = (file: string) => `"$(${hash} < ${file} | cut -d ' ' -f 1)"`;
  // A temp file in the target's folder, then a rename over it: a reader never sees half a file.
  const write = (target: string, content: string) => [
    `tmp=$(mktemp ${shellQuote(`${target}.XXXXXX`)})`,
    `printf '%s' ${shellQuote(base64(content))} | ${decode} > "$tmp"`,
    'chmod 0644 "$tmp"',
    `mv -f "$tmp" ${shellQuote(target)}`,
  ];
  const lines = ['set -eu', 'umask 022', "tmp=''", `trap '[ -z "$tmp" ] || rm -f "$tmp"' EXIT`];
  for (const step of steps) {
    if (step.action === 'run') {
      lines.push(step.argv.map(shellQuote).join(' '));
      continue;
    }
    const file = shellQuote(step.path);
    if (step.action === 'writeFile')
      lines.push(`mkdir -p ${shellQuote(path.posix.dirname(step.path))}`, ...write(step.path, step.content));
    else if (step.action === 'replaceFile')
      lines.push(
        `[ -f ${file} ] && [ ${digest(file)} = ${shellQuote(step.expectSha256)} ] || exit ${CHANGED_OUTSIDE}`,
        ...write(step.path, step.content),
      );
    else
      lines.push(
        `if [ -e ${file} ]; then [ ${digest(file)} = ${shellQuote(step.expectSha256)} ] || exit ${CHANGED_OUTSIDE}; rm -f ${file}; fi`,
      );
  }
  return `${lines.join('\n')}\n`;
}

function powershellScript(steps: readonly SystemStep[]): string {
  const digest = (file: string) =>
    `(Get-FileHash -Algorithm SHA256 -LiteralPath ${file}).Hash.ToLowerInvariant()`;
  const write = (target: string, content: string) => [
    `$tmp = ${powershellQuote(`${target}.${brand.executableName}-tmp`)}`,
    `[IO.File]::WriteAllBytes($tmp, [Convert]::FromBase64String(${powershellQuote(base64(content))}))`,
    `Move-Item -LiteralPath $tmp -Destination ${powershellQuote(target)} -Force`,
  ];
  const lines = ["$ErrorActionPreference = 'Stop'"];
  for (const step of steps) {
    if (step.action === 'run') {
      lines.push(
        `& ${step.argv.map(powershellQuote).join(' ')}`,
        'if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }',
      );
      continue;
    }
    const file = powershellQuote(step.path);
    if (step.action === 'writeFile') lines.push(...write(step.path, step.content));
    else if (step.action === 'replaceFile')
      lines.push(
        `if (-not (Test-Path -LiteralPath ${file}) -or ${digest(file)} -ne ${powershellQuote(step.expectSha256)}) { exit ${CHANGED_OUTSIDE} }`,
        ...write(step.path, step.content),
      );
    else
      lines.push(
        `if (Test-Path -LiteralPath ${file}) { if (${digest(file)} -ne ${powershellQuote(step.expectSha256)}) { exit ${CHANGED_OUTSIDE} }; Remove-Item -LiteralPath ${file} -Force }`,
      );
  }
  lines.push('exit 0');
  return `${lines.join('\r\n')}\r\n`;
}

/** The one script that runs `steps` on `platform`: /bin/sh text on macOS and Linux, PowerShell on Windows. */
export function renderScript(
  steps: readonly SystemStep[],
  platform: NodeJS.Platform,
  allowedPaths: readonly string[],
): string {
  const allowed = new Set(allowedPaths);
  for (const step of steps) checkStep(step, allowed);
  return platform === 'win32' ? powershellScript(steps) : posixScript(steps, platform);
}

/** The status at the end of osascript's error: `… (-128)` when the user cancelled, `(3)` for the script's own. */
const osascriptStatus = (stderr: string): string | undefined => /\((-?\d+)\)\s*$/.exec(stderr.trim())?.[1];

/**
 * Runs the admin steps of one change behind one OS prompt; the caller runs the others as the user. `manual` means
 * there is no way to ask for admin here (Linux without pkexec or a polkit agent): the user runs the script themselves.
 */
export async function runElevated(
  steps: readonly SystemStep[],
  options: {
    platform: NodeJS.Platform;
    prompt: string;
    run: ElevationRunner;
    allowedPaths: readonly string[];
  },
): Promise<ElevationOutcome> {
  const admin = steps.filter((step) => step.admin);
  if (admin.length === 0) return 'done';
  const { platform, run } = options;
  const script = renderScript(admin, platform, options.allowedPaths);
  if (platform === 'darwin') {
    const applescript = `do shell script ${applescriptString(script)} with prompt ${applescriptString(options.prompt)} with administrator privileges`;
    const result = await run('/usr/bin/osascript', ['-e', applescript]);
    if (result.code === 0) return 'done';
    const status = osascriptStatus(result.stderr);
    return status === '-128' ? 'cancelled' : status === String(CHANGED_OUTSIDE) ? 'changedOutside' : 'failed';
  }
  if (platform === 'win32') {
    const powershell = windowsSystemProgram('WindowsPowerShell\\v1.0\\powershell.exe');
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    if (encoded.length > MAX_ENCODED)
      throw new SystemChangeError('elevationFailed', 'The change is too large for one Windows prompt');
    // UAC's own prompt; base64 holds nothing PowerShell would read inside single quotes.
    const outer = `$p = Start-Process -FilePath ${powershellQuote(powershell)} -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand','${encoded}'; exit $p.ExitCode`;
    const result = await run(powershell, ['-NoProfile', '-NonInteractive', '-Command', outer]);
    if (result.code === 0) return 'done';
    if (/canceled by the user/i.test(result.stderr)) return 'cancelled';
    return result.code === CHANGED_OUTSIDE ? 'changedOutside' : 'failed';
  }
  const result = await run(PKEXEC, ['/bin/sh', '-c', script]);
  if (result.missing || result.code === 127) return 'manual';
  if (result.code === 126) return 'cancelled';
  if (result.code === 0) return 'done';
  return result.code === CHANGED_OUTSIDE ? 'changedOutside' : 'failed';
}

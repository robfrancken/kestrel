import { createHash } from 'node:crypto';
import path from 'node:path';

import { brand } from '@suite/brand';
import { suiteError, type SystemProblem, type SystemStep } from '@suite/contracts';

import { applescriptString, powershellQuote, shellQuote } from '#core/util/shell-quote';
import { windowsSystemProgram } from '#core/util/which';

// Running a system change's admin steps (sites Phase 3 plan §3.2.1): one script per change, so one OS prompt, from a
// fixed template per OS. Every path must be on the change's allowed list and every command word must pass a strict
// pattern; then one function quotes each value for the script's language. File contents travel as base64 and are
// decoded by the script. replaceFile and removeFile compare the file's SHA-256 inside the script first and exit 3 when
// it changed. A written file's own SHA-256 is checked in the script before it is moved into place, so a later step (a
// trust store's update tool) never reads anything but the bytes the preview showed. The OS asks for the password in its
// own dialog: {brand} never sees one.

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
/** Linux takes one argument of at most 128 KiB (MAX_ARG_STRLEN): pkexec's `sh -c <script>`. */
const MAX_LINUX_SCRIPT = 128 * 1024 - 1;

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
/** SHA-256 of text as UTF-8, in hex: what the scripts and the records compare files by. */
export const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/** Root's own PATH: never the user's, which could name a `mv` or `base64` from a folder the user can write. */
const ROOT_PATH = 'PATH=/usr/bin:/bin:/usr/sbin:/sbin; export PATH';

function posixScript(steps: readonly SystemStep[], platform: NodeJS.Platform): string {
  const decode = platform === 'darwin' ? 'base64 -D' : 'base64 -d';
  const hash = platform === 'darwin' ? 'shasum -a 256' : 'sha256sum';
  // The file must still be the one previewed (3); a hash that can't be read is a failure (1), not a change.
  const expect = (file: string, sha: string) =>
    `d=$(${hash} < ${file} | cut -d ' ' -f 1); [ -n "$d" ] || exit 1; [ "$d" = ${shellQuote(sha)} ] || exit ${CHANGED_OUTSIDE}`;
  // A temp file in the target's folder (root's, so no one else can swap it), checked against the content's own
  // SHA-256, then a rename over the target: a reader never sees half a file, or another one.
  const write = (target: string, content: string) => [
    `tmp=$(mktemp ${shellQuote(`${target}.XXXXXX`)})`,
    `printf '%s' ${shellQuote(base64(content))} | ${decode} > "$tmp"`,
    `w=$(${hash} < "$tmp" | cut -d ' ' -f 1); [ "$w" = ${shellQuote(sha256(content))} ] || exit 1`,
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
      // Create only: a file already there is someone else's, and is never overwritten.
      lines.push(
        `if [ -e ${file} ] || [ -L ${file} ]; then exit ${CHANGED_OUTSIDE}; fi`,
        `mkdir -p ${shellQuote(path.posix.dirname(step.path))}`,
        ...write(step.path, step.content),
      );
    else if (step.action === 'replaceFile')
      lines.push(
        `[ -f ${file} ] || exit ${CHANGED_OUTSIDE}`,
        expect(file, step.expectSha256),
        ...write(step.path, step.content),
      );
    else lines.push(`if [ -e ${file} ]; then ${expect(file, step.expectSha256)}; rm -f ${file}; fi`);
  }
  // The steps run in a subshell; its own failures come out as 1, so a 126 or 127 is pkexec's alone.
  const body = lines.map((line) => `  ${line}`).join('\n');
  return `${ROOT_PATH}\n(\n${body}\n)\nrc=$?\ncase $rc in 0|${CHANGED_OUTSIDE}) exit $rc ;; *) exit 1 ;; esac\n`;
}

function powershellScript(steps: readonly SystemStep[]): string {
  const expect = (file: string, sha: string) =>
    `$d = (Get-FileHash -Algorithm SHA256 -LiteralPath ${file}).Hash; if (-not $d) { exit 1 }; if ($d.ToLowerInvariant() -ne ${powershellQuote(sha)}) { exit ${CHANGED_OUTSIDE} }`;
  const write = (target: string, content: string) => [
    `$tmp = ${powershellQuote(`${target}.${brand.executableName}-tmp`)}`,
    `try { [IO.File]::WriteAllBytes($tmp, [Convert]::FromBase64String(${powershellQuote(base64(content))})); if ((Get-FileHash -Algorithm SHA256 -LiteralPath $tmp).Hash.ToLowerInvariant() -ne ${powershellQuote(sha256(content))}) { exit 1 }; Move-Item -LiteralPath $tmp -Destination ${powershellQuote(target)} -Force } finally { if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Force } }`,
  ];
  const lines = ["$ErrorActionPreference = 'Stop'"];
  for (const step of steps) {
    if (step.action === 'run') {
      lines.push(`& ${step.argv.map(powershellQuote).join(' ')}`, 'if ($LASTEXITCODE -ne 0) { exit 1 }');
      continue;
    }
    const file = powershellQuote(step.path);
    if (step.action === 'writeFile')
      lines.push(
        `if (Test-Path -LiteralPath ${file}) { exit ${CHANGED_OUTSIDE} }`,
        ...write(step.path, step.content),
      );
    else if (step.action === 'replaceFile')
      lines.push(
        `if (-not (Test-Path -LiteralPath ${file})) { exit ${CHANGED_OUTSIDE} }`,
        expect(file, step.expectSha256),
        ...write(step.path, step.content),
      );
    else
      lines.push(
        `if (Test-Path -LiteralPath ${file}) { ${expect(file, step.expectSha256)}; Remove-Item -LiteralPath ${file} -Force }`,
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
    // UAC's cancel is error 1223 (ERROR_CANCELLED), whatever the language; it is passed on as the exit code.
    const outer = `try { $p = Start-Process -FilePath ${powershellQuote(powershell)} -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand','${encoded}'; exit $p.ExitCode } catch { $e = $_.Exception; while ($e) { if ($e.NativeErrorCode -eq 1223) { exit 1223 }; $e = $e.InnerException }; exit 1 }`;
    const result = await run(powershell, ['-NoProfile', '-NonInteractive', '-Command', outer]);
    if (result.code === 0) return 'done';
    if (result.code === 1223) return 'cancelled';
    return result.code === CHANGED_OUTSIDE ? 'changedOutside' : 'failed';
  }
  if (Buffer.byteLength(script) > MAX_LINUX_SCRIPT)
    throw new SystemChangeError('elevationFailed', 'The change is too large for one Linux prompt');
  const result = await run(PKEXEC, ['/bin/sh', '-c', script]);
  if (result.missing || result.code === 127) return 'manual';
  if (result.code === 126) return 'cancelled';
  if (result.code === 0) return 'done';
  return result.code === CHANGED_OUTSIDE ? 'changedOutside' : 'failed';
}

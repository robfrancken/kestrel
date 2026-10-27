import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { SystemStep } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import {
  renderScript,
  runElevated,
  type ElevationResult,
  type ElevationRunner,
} from '#core/applets/sites/system/elevate';

// One elevated script per change (sites Phase 3 plan §3.2.1): a fixed template per OS, every path from the allowed
// list, every other value checked then quoted, file contents as base64, and replaceFile a compare-and-swap that exits
// 3 when the file changed. Each OS's script is rendered and syntax-checked here; one runs without privileges against a
// temp folder to prove the compare-and-swap and the atomic write. Nothing runs elevated: the elevation commands
// (osascript with administrator privileges, pkexec, Start-Process -Verb RunAs) are faked.

const HOSTILE = 'nameserver 127.0.0.1\n# $(touch /tmp/pwned) `id` \'quote\' "double" %PATH% ^\n';
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const steps = (target: string): SystemStep[] => [
  { action: 'writeFile', path: target, content: HOSTILE, admin: true },
  { action: 'run', argv: ['systemctl', 'restart', 'systemd-resolved'], admin: true },
];

function hasProgram(name: string): boolean {
  return spawnSync(name, ['--version'], { stdio: 'ignore' }).error === undefined;
}

/** `bash -n`: the script parses. */
const parses = (script: string) => spawnSync('bash', ['-n'], { input: script }).status === 0;

describe('renderScript', () => {
  it('renders one POSIX script per change, contents as base64, every value quoted', () => {
    for (const platform of ['darwin', 'linux'] as const) {
      const script = renderScript(steps('/etc/resolver/test'), platform, ['/etc/resolver/test']);
      expect(parses(script), platform).toBe(true);
      expect(script).toContain(Buffer.from(HOSTILE).toString('base64'));
      expect(script).not.toContain('$(touch');
      expect(script).not.toContain('nameserver');
      expect(script).toContain(platform === 'darwin' ? 'base64 -D' : 'base64 -d');
      expect(script).toContain("'systemctl' 'restart' 'systemd-resolved'");
    }
  });

  it('renders a PowerShell script with the contents as base64', () => {
    const hosts = 'C:\\Windows\\System32\\drivers\\etc\\hosts';
    const script = renderScript(
      [{ action: 'replaceFile', path: hosts, content: HOSTILE, expectSha256: 'a'.repeat(64), admin: true }],
      'win32',
      [hosts],
    );
    expect(script).toContain(`[Convert]::FromBase64String('${Buffer.from(HOSTILE).toString('base64')}')`);
    expect(script).toContain(
      "Get-FileHash -Algorithm SHA256 -LiteralPath 'C:\\Windows\\System32\\drivers\\etc\\hosts'",
    );
    expect(script).toContain(`'${'a'.repeat(64)}'`);
    expect(script).toMatch(/exit 3/);
    expect(script).not.toContain('$(touch');
  });

  it.skipIf(!hasProgram('pwsh'))('renders PowerShell that parses', () => {
    const hosts = 'C:\\Windows\\System32\\drivers\\etc\\hosts';
    const script = renderScript(
      [{ action: 'replaceFile', path: hosts, content: HOSTILE, expectSha256: 'a'.repeat(64), admin: true }],
      'win32',
      [hosts],
    );
    const check =
      '$e = $null; [void][System.Management.Automation.Language.Parser]::ParseInput($input | Out-String, [ref]$null, [ref]$e); exit $e.Count';
    expect(spawnSync('pwsh', ['-NoProfile', '-Command', check], { input: script }).status).toBe(0);
  });

  it('runs every POSIX script with root’s own PATH, never the user’s', () => {
    for (const platform of ['darwin', 'linux'] as const)
      expect(renderScript(steps('/etc/resolver/test'), platform, ['/etc/resolver/test']).split('\n')[0]).toBe(
        'PATH=/usr/bin:/bin:/usr/sbin:/sbin; export PATH',
      );
  });

  it('refuses a path outside the allowed list, and a hostile word in a command', () => {
    expect(() => renderScript(steps('/etc/passwd'), 'darwin', ['/etc/resolver/test'])).toThrow();
    expect(() =>
      renderScript([{ action: 'run', argv: ['sh', '-c', '$(id)'], admin: true }], 'linux', []),
    ).toThrow();
    expect(() =>
      renderScript(
        [{ action: 'removeFile', path: '/etc/resolver/test', expectSha256: 'not a hash', admin: true }],
        'darwin',
        ['/etc/resolver/test'],
      ),
    ).toThrow();
  });

  it('writes atomically, and replaceFile exits 3 when the file changed (run unprivileged on a temp folder)', () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'suite-elevate-'));
    folders.push(folder);
    const target = path.join(folder, 'hosts');
    writeFileSync(target, 'original\n');
    const replace = (expect: string) =>
      renderScript(
        [{ action: 'replaceFile', path: target, content: HOSTILE, expectSha256: expect, admin: true }],
        process.platform === 'darwin' ? 'darwin' : 'linux',
        [target],
      );

    const stale = spawnSync('/bin/sh', ['-c', replace(sha256('something else\n'))]);
    expect(stale.status).toBe(3);
    expect(readFileSync(target, 'utf8')).toBe('original\n');

    const fresh = spawnSync('/bin/sh', ['-c', replace(sha256('original\n'))]);
    expect(fresh.status).toBe(0);
    expect(readFileSync(target, 'utf8')).toBe(HOSTILE);
    expect(existsSync('/tmp/pwned')).toBe(false);

    const remove = renderScript(
      [{ action: 'removeFile', path: target, expectSha256: sha256(HOSTILE), admin: true }],
      process.platform === 'darwin' ? 'darwin' : 'linux',
      [target],
    );
    expect(spawnSync('/bin/sh', ['-c', remove]).status).toBe(0);
    expect(existsSync(target)).toBe(false);
    expect(execFileSync('ls', [folder]).toString()).toBe('');
  });

  it('writeFile only creates: a file already there exits 3 and is left as it was (unprivileged, temp folder)', () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'suite-elevate-'));
    folders.push(folder);
    const target = path.join(folder, 'test');
    writeFileSync(target, 'nameserver 127.0.0.1\n# another tool’s\n');
    const platform = process.platform === 'darwin' ? 'darwin' : 'linux';

    const write = renderScript(
      [{ action: 'writeFile', path: target, content: HOSTILE, admin: true }],
      platform,
      [target],
    );

    expect(spawnSync('/bin/sh', ['-c', write]).status).toBe(3);
    expect(readFileSync(target, 'utf8')).toBe('nameserver 127.0.0.1\n# another tool’s\n');
  });

  it('exits 1 for its own failures, so pkexec’s 126 and 127 mean only what pkexec says', () => {
    const platform = process.platform === 'darwin' ? 'darwin' : 'linux';
    const script = renderScript([{ action: 'run', argv: ['no-such-command-x9'], admin: true }], platform, []);

    expect(spawnSync('/bin/sh', ['-c', script]).status).toBe(1);
  });

  it('removes Windows’ temp file whatever happens, and checks an empty hash as a failure', () => {
    const hosts = 'C:\\Windows\\System32\\drivers\\etc\\hosts';
    const script = renderScript(
      [{ action: 'replaceFile', path: hosts, content: HOSTILE, expectSha256: 'a'.repeat(64), admin: true }],
      'win32',
      [hosts],
    );
    expect(script).toMatch(
      /finally \{ if \(Test-Path -LiteralPath \$tmp\) \{ Remove-Item -LiteralPath \$tmp -Force \} \}/,
    );
    expect(script).toMatch(/if \(-not \$d\) \{ exit 1 \}/);
    const create = renderScript(
      [{ action: 'writeFile', path: hosts, content: HOSTILE, admin: true }],
      'win32',
      [hosts],
    );
    expect(create).toContain(`if (Test-Path -LiteralPath '${hosts}') { exit 3 }`);
  });
});

describe('runElevated', () => {
  /** A runner that records each call and answers as told. */
  function fake(result: Partial<ElevationResult>) {
    const calls: { file: string; args: readonly string[] }[] = [];
    const run: ElevationRunner = (file, args) => {
      calls.push({ file, args });
      return Promise.resolve({ code: 0, stderr: '', missing: false, ...result });
    };
    return { calls, run };
  }

  const target = '/etc/resolver/test';
  const elevate = (platform: NodeJS.Platform, run: ElevationRunner) =>
    runElevated(steps(target), { platform, prompt: 'Turn on .test names', run, allowedPaths: [target] });

  it('macOS: one osascript prompt with administrator privileges; -128 is cancelled, 3 changed outside', async () => {
    const done = fake({});
    expect(await elevate('darwin', done.run)).toBe('done');
    expect(done.calls).toHaveLength(1);
    expect(done.calls[0]?.file).toBe('/usr/bin/osascript');
    const [flag, applescript = ''] = done.calls[0]?.args ?? [];
    expect(flag).toBe('-e');
    expect(applescript).toMatch(
      /^do shell script ".*" with prompt "Turn on \.test names" with administrator privileges$/s,
    );
    expect(applescript).not.toContain('$(touch');

    const cancelled = fake({ code: 1, stderr: '0:200: execution error: User canceled. (-128)\n' });
    expect(await elevate('darwin', cancelled.run)).toBe('cancelled');
    const changed = fake({
      code: 1,
      stderr: '0:200: execution error: The command exited with a non-zero status. (3)\n',
    });
    expect(await elevate('darwin', changed.run)).toBe('changedOutside');
    expect(await elevate('darwin', fake({ code: 1, stderr: 'something else (1)' }).run)).toBe('failed');
  });

  it('Linux: pkexec with the script; 126 is cancelled, 127 or no pkexec is manual', async () => {
    const done = fake({});
    expect(await elevate('linux', done.run)).toBe('done');
    expect(done.calls[0]?.file).toBe('/usr/bin/pkexec');
    expect(done.calls[0]?.args.slice(0, 2)).toEqual(['/bin/sh', '-c']);
    expect(parses(done.calls[0]?.args[2] ?? '')).toBe(true);

    expect(await elevate('linux', fake({ code: 126 }).run)).toBe('cancelled');
    expect(await elevate('linux', fake({ code: 127 }).run)).toBe('manual');
    expect(await elevate('linux', fake({ code: null, missing: true }).run)).toBe('manual');
    expect(await elevate('linux', fake({ code: 3 }).run)).toBe('changedOutside');
  });

  it('Windows: Start-Process -Verb RunAs with the script encoded; a cancelled UAC prompt is cancelled', async () => {
    const hosts = 'C:\\Windows\\System32\\drivers\\etc\\hosts';
    const replace: SystemStep[] = [
      { action: 'replaceFile', path: hosts, content: HOSTILE, expectSha256: 'a'.repeat(64), admin: true },
    ];
    const done = fake({});
    expect(
      await runElevated(replace, { platform: 'win32', prompt: 'x', run: done.run, allowedPaths: [hosts] }),
    ).toBe('done');
    expect(done.calls[0]?.file).toMatch(/\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/);
    const outer = done.calls[0]?.args.at(-1) ?? '';
    expect(outer).toContain('-Verb RunAs');
    const encoded = /'-EncodedCommand','([A-Za-z0-9+/=]+)'/.exec(outer)?.[1] ?? '';
    expect(Buffer.from(encoded, 'base64').toString('utf16le')).toBe(renderScript(replace, 'win32', [hosts]));

    expect(outer).toContain('NativeErrorCode -eq 1223');
    // UAC's cancel, by its error code (1223), in any language.
    const cancelled = fake({ code: 1223, stderr: 'Der Vorgang wurde vom Benutzer abgebrochen.' });
    expect(
      await runElevated(replace, {
        platform: 'win32',
        prompt: 'x',
        run: cancelled.run,
        allowedPaths: [hosts],
      }),
    ).toBe('cancelled');
  });

  it('asks nothing when no step needs admin', async () => {
    const none = fake({});
    expect(
      await runElevated([{ action: 'run', argv: ['true'], admin: false }], {
        platform: 'darwin',
        prompt: 'x',
        run: none.run,
        allowedPaths: [],
      }),
    ).toBe('done');
    expect(none.calls).toEqual([]);
  });
});

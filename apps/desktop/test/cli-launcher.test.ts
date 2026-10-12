import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// CONN-10: the command-line launcher the macOS app installs on the PATH (build/cli/launcher.sh, bundled as
// Contents/Resources/bin/<executable>). It runs the app's binary with the arguments it was given, from the caller's
// folder, detached from the terminal; a running app gets them as `second-instance` argv.

const LAUNCHER = path.resolve(__dirname, '../build/cli/launcher.sh');
const WINDOWS_LAUNCHER = path.resolve(__dirname, '../build/cli/launcher.cmd');

describe.skipIf(process.platform === 'win32')('the macOS launcher script', () => {
  let root: string;
  let record: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'suite-cli-'));
    record = path.join(root, 'record.txt');
    const contents = path.join(root, 'Acme Tools.app', 'Contents');
    mkdirSync(path.join(contents, 'MacOS'), { recursive: true });
    mkdirSync(path.join(contents, 'Resources', 'bin'), { recursive: true });
    // The fake app binary writes its folder, ELECTRON_RUN_AS_NODE and one argument per line.
    const binary = path.join(contents, 'MacOS', 'Acme Tools');
    writeFileSync(
      binary,
      `#!/bin/sh\n{ pwd; echo "node=\${ELECTRON_RUN_AS_NODE-unset}"; for a in "$@"; do echo "$a"; done; } > "${record}.tmp"\nmv "${record}.tmp" "${record}"\n`,
    );
    chmodSync(binary, 0o755);
    const script = path.join(contents, 'Resources', 'bin', 'acme');
    writeFileSync(script, readFileSync(LAUNCHER));
    chmodSync(script, 0o755);
    mkdirSync(path.join(root, 'usr-local-bin'));
    symlinkSync(script, path.join(root, 'usr-local-bin', 'acme'));
    mkdirSync(path.join(root, 'work'));
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  async function recorded(): Promise<string[]> {
    for (let i = 0; i < 100 && !existsSync(record); i++)
      await new Promise((resolve) => setTimeout(resolve, 50));
    return readFileSync(record, 'utf8').trimEnd().split('\n');
  }

  it('runs the app binary through a PATH symlink with every argument, from the caller’s folder', async () => {
    const result = spawnSync(
      path.join(root, 'usr-local-bin', 'acme'),
      ['postgres://me@db.example.com/app', 'my file.sqlite'],
      { cwd: path.join(root, 'work'), env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 10_000 },
    );
    expect(result.status).toBe(0);
    const [cwd, node, ...args] = await recorded();
    expect(cwd).toBe(realPath(path.join(root, 'work')));
    // Editors built on Electron export ELECTRON_RUN_AS_NODE, which would start the app as plain Node.
    expect(node).toBe('node=unset');
    expect(args).toEqual(['postgres://me@db.example.com/app', 'my file.sqlite']);
  });

  it('follows a relative symlink, and a chain of them', async () => {
    const links = path.join(root, 'links');
    mkdirSync(links);
    symlinkSync('../usr-local-bin/acme', path.join(links, 'acme'));
    const result = spawnSync(path.join(links, 'acme'), ['a.db'], {
      cwd: path.join(root, 'work'),
      timeout: 10_000,
    });
    expect(result.status).toBe(0);
    expect((await recorded()).slice(2)).toEqual(['a.db']);
  });

  it('returns at once instead of holding the terminal while the app runs', () => {
    const binary = path.join(root, 'Acme Tools.app', 'Contents', 'MacOS', 'Acme Tools');
    writeFileSync(binary, '#!/bin/sh\nsleep 30\n');
    const started = Date.now();
    const result = spawnSync(path.join(root, 'usr-local-bin', 'acme'), [], { timeout: 10_000 });
    expect(result.status).toBe(0);
    expect(Date.now() - started).toBeLessThan(5_000);
    spawnSync('pkill', ['-f', binary]);
  });
});

describe('the Windows launcher script', () => {
  const script = readFileSync(WINDOWS_LAUNCHER, 'utf8');

  it('starts <its own name>.exe two folders up, detached, with every argument', () => {
    expect(script).toMatch(/start "" "%~dp0\.\.\\\.\.\\%~n0\.exe" %\*/);
  });

  it('clears ELECTRON_RUN_AS_NODE first', () => {
    expect(script).toMatch(/set "ELECTRON_RUN_AS_NODE="/);
  });
});

function realPath(p: string): string {
  return spawnSync('pwd', ['-P'], { cwd: p }).stdout.toString().trim();
}

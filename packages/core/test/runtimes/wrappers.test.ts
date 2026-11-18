import { describe, expect, it } from 'vitest';

import { classifyScript, SCRIPT_HEAD_BYTES } from '#core/runtimes/wrappers';

import { fakeFs } from './fake-fs';

// Local sites design §6.1: a candidate that is a script running PHP in a container is a wrapper; Herd's shims are
// resolved to the binary they pick.

const LERD_PHP = '/Users/ada/.local/share/lerd/bin/php';
const HERD_MAC = '/Users/ada/Library/Application Support/Herd/bin';
const HERD_WIN = 'C:\\Users\\ada\\.config\\herd\\bin';

const posix = (script: string, file = '/Users/ada/bin/php') =>
  classifyScript(file, fakeFs('darwin', { [file]: script }), 'darwin');

describe('classifyScript', () => {
  it("lists Lerd's php script as a lerd wrapper", () => {
    const script =
      '#!/bin/sh\nLERD="/Users/ada/.local/bin/lerd"\n[ -x "$LERD" ] || LERD=lerd\nexec "$LERD" php "$@"\n';
    expect(classifyScript(LERD_PHP, fakeFs('darwin', { [LERD_PHP]: script }), 'darwin')).toEqual({
      kind: 'wrapper',
      wrapper: 'lerd',
    });
    expect(posix('#!/bin/sh\nexec lerd php "$@"\n')).toEqual({ kind: 'wrapper', wrapper: 'lerd' });
  });

  it("lists Lerd's node, npm, npx and composer scripts as lerd wrappers too (running one starts its containers)", () => {
    // Lerd's own node shim, as it ships.
    const node = [
      '#!/bin/sh',
      'LERD="/Users/ada/.local/bin/lerd"',
      'if [ -x "$LERD" ]; then',
      '  exec "$LERD" node "$@"',
      'fi',
      'MISE="/Users/ada/.local/bin/mise"',
      'exec "$MISE" exec node -- node "$@"',
      '',
    ].join('\n');
    expect(posix(node, '/Users/ada/.local/share/lerd/bin/node')).toEqual({
      kind: 'wrapper',
      wrapper: 'lerd',
    });
    for (const tool of ['npm', 'npx', 'composer'])
      expect(
        posix(`#!/bin/sh\nexec "$LERD" ${tool} "$@"\n`, `/Users/ada/.local/share/lerd/bin/${tool}`),
      ).toEqual({
        kind: 'wrapper',
        wrapper: 'lerd',
      });
    // A script that only mentions lerd in passing is not one.
    expect(
      posix('#!/bin/sh\n# installed alongside lerd-free tools\nexec /usr/local/bin/node "$@"\n'),
    ).toEqual({
      kind: 'script',
    });
  });

  it('lists a script that runs Sail as a sail wrapper, even though Sail runs Docker', () => {
    expect(posix('#!/usr/bin/env bash\nexec ./vendor/bin/sail php "$@"\n')).toEqual({
      kind: 'wrapper',
      wrapper: 'sail',
    });
  });

  it('lists a script that runs docker or podman as a container wrapper', () => {
    const docker = '#!/bin/sh\nexec docker run --rm -v "$PWD":/app -w /app php:8.3-cli php "$@"\n';
    expect(posix(docker)).toEqual({ kind: 'wrapper', wrapper: 'container' });
    expect(posix('#!/bin/bash\npodman exec -it web php "$@"\n')).toEqual({
      kind: 'wrapper',
      wrapper: 'container',
    });
    const bat = 'C:\\tools\\php.bat';
    const fs = fakeFs('win32', { [bat]: '@echo off\r\ndocker compose exec app php %*\r\n' });
    expect(classifyScript(bat, fs, 'win32')).toEqual({ kind: 'wrapper', wrapper: 'container' });
  });

  it("resolves Herd's macOS php script to the php8x it runs", () => {
    const shim = `${HERD_MAC}/php`;
    const fs = fakeFs('darwin', {
      [shim]: '#!/bin/bash\n# Laravel Herd\n"$(dirname "$0")/php84" "$@"\n',
      [`${HERD_MAC}/php84`]: null,
      [`${HERD_MAC}/php83`]: null,
    });
    expect(classifyScript(shim, fs, 'darwin')).toEqual({ kind: 'shim', binary: `${HERD_MAC}/php84` });
  });

  it("resolves Herd's php.bat on Windows to php8x\\php.exe", () => {
    const shim = `${HERD_WIN}\\php.bat`;
    const fs = fakeFs('win32', {
      [shim]: '@echo off\r\n"%~dp0php83\\php.exe" %*\r\n',
      [`${HERD_WIN}\\php83\\php.exe`]: null,
      [`${HERD_WIN}\\php84\\php.exe`]: null,
    });
    expect(classifyScript(shim, fs, 'win32')).toEqual({
      kind: 'shim',
      binary: `${HERD_WIN}\\php83\\php.exe`,
    });
  });

  it('leaves a Herd shim unresolved when it names no php8x that exists, or several', () => {
    const shim = `${HERD_MAC}/php`;
    const missing = fakeFs('darwin', { [shim]: '#!/bin/bash\n"$(dirname "$0")/php84" "$@"\n' });
    expect(classifyScript(shim, missing, 'darwin')).toEqual({ kind: 'script' });
    const several = fakeFs('darwin', {
      [shim]: '#!/bin/bash\ncase "$V" in 83) exec "$D/php83" "$@";; *) exec "$D/php84" "$@";; esac\n',
      [`${HERD_MAC}/php83`]: null,
      [`${HERD_MAC}/php84`]: null,
    });
    expect(classifyScript(shim, several, 'darwin')).toEqual({ kind: 'script' });
  });

  it('resolves only shims of Herd, not any script that names a php', () => {
    const fs = fakeFs('darwin', { '/Users/ada/bin/php': '#!/bin/sh\nexec "$HOME/bin/php84" "$@"\n' });
    fs.isFile = () => true;
    expect(classifyScript('/Users/ada/bin/php', fs, 'darwin')).toEqual({ kind: 'script' });
  });

  it('is no wrapper for a binary, or for a script that runs PHP on the host', () => {
    expect(
      classifyScript('/opt/homebrew/bin/php', fakeFs('darwin', ['/opt/homebrew/bin/php']), 'darwin'),
    ).toEqual({
      kind: 'binary',
    });
    expect(classifyScript('/usr/bin/php', fakeFs('linux', ['/usr/bin/php']), 'linux')).toEqual({
      kind: 'binary',
    });
    expect(classifyScript('C:\\php\\php.exe', fakeFs('win32', ['C:\\php\\php.exe']), 'win32')).toEqual({
      kind: 'binary',
    });
    expect(
      posix('#!/bin/sh\n# runs php, not in docker\nexec /usr/bin/php -d memory_limit=-1 "$@"\n'),
    ).toEqual({
      kind: 'script',
    });
  });

  it('reads only the first 4 KB', () => {
    const file = '/Users/ada/bin/php';
    const fs = fakeFs('darwin', {
      [file]: `#!/bin/sh\n${'# padding\n'.repeat(500)}exec docker run php "$@"\n`,
    });
    expect(classifyScript(file, fs, 'darwin')).toEqual({ kind: 'script' });
    expect(SCRIPT_HEAD_BYTES).toBe(4096);
    expect(fs.reads).toEqual([{ file, bytes: 4096 }]);
  });

  it('treats a file it cannot read as a binary', () => {
    expect(classifyScript('/gone/php', fakeFs('darwin', []), 'darwin')).toEqual({ kind: 'binary' });
  });
});

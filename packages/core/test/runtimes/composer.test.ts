import { describe, expect, it } from 'vitest';

import { composerMissing, findComposer } from '#core/runtimes/composer';
import { fakeFs } from './fake-fs';

// Composer for a site's PHP (#911's note): the first Composer that is a PHP file on the site's PATH, run by the site's
// own PHP; a container tool's shim is passed over, and named when it is all there is. Fake files only: nothing here
// runs, and no container tool is asked.

const LERD = '/Users/ada/.local/share/lerd/bin/composer';
const LERD_SHIM =
  '#!/bin/sh\nLERD="/Users/ada/.local/bin/lerd"\n[ -x "$LERD" ] || LERD=lerd\nexec "$LERD" composer "$@"\n';
const PHAR =
  "#!/usr/bin/env php\n<?php\n/* Composer stub */\nPhar::mapPhar('composer.phar');\n__HALT_COMPILER(); ?>";
const BREW = '/opt/homebrew/bin/composer';

const search = (files: Record<string, string>, pathEnv: string, extraDirs?: string[]) => ({
  pathEnv,
  platform: 'darwin' as const,
  fs: fakeFs('darwin', files),
  ...(extraDirs ? { extraDirs } : {}),
});

describe('findComposer', () => {
  it('passes over Lerd’s shim before it on PATH, and finds the real Composer after it', () => {
    const found = findComposer(
      search({ [LERD]: LERD_SHIM, [BREW]: PHAR }, '/Users/ada/.local/share/lerd/bin:/opt/homebrew/bin'),
    );
    expect(found).toEqual({ file: BREW });
  });

  it('takes a composer.phar, with or without its #! line, and a GUI app’s install folders after PATH', () => {
    expect(findComposer(search({ '/tools/composer.phar': PHAR }, '/tools'))).toEqual({
      file: '/tools/composer.phar',
    });
    expect(findComposer(search({ '/tools/composer.phar': '<?php // stub' }, '/tools'))).toEqual({
      file: '/tools/composer.phar',
    });
    expect(findComposer(search({ [BREW]: PHAR }, '/usr/bin', ['/opt/homebrew/bin']))).toEqual({ file: BREW });
    // Whatever words its manifest holds after the stub.
    expect(findComposer(search({ [BREW]: `${PHAR}\nsrc/Docker/podman.php` }, '/opt/homebrew/bin'))).toEqual({
      file: BREW,
    });
  });

  it('passes over a script that picks its own php, and takes the phar beside it', () => {
    const files = {
      '/herd/bin/composer': '#!/bin/sh\nexec php "$(dirname "$0")/composer.phar" "$@"\n',
      '/herd/bin/composer.phar': PHAR,
    };
    expect(findComposer(search(files, '/herd/bin'))).toEqual({ file: '/herd/bin/composer.phar' });
  });

  it('names the first container tool’s shim when only shims are found, and nothing when there is none', () => {
    const sail = '#!/bin/sh\nexec ./vendor/bin/sail composer "$@"\n';
    const docker = '#!/bin/sh\nexec docker compose exec app composer "$@"\n';
    expect(
      findComposer(
        search({ [LERD]: LERD_SHIM, '/a/composer': docker }, '/Users/ada/.local/share/lerd/bin:/a'),
      ),
    ).toEqual({
      file: null,
      wrapper: 'lerd',
    });
    expect(findComposer(search({ '/a/composer': sail }, '/a'))).toEqual({ file: null, wrapper: 'sail' });
    expect(findComposer(search({ '/a/composer': docker }, '/a'))).toEqual({
      file: null,
      wrapper: 'container',
    });
    expect(findComposer(search({}, '/a:/b'))).toEqual({ file: null, wrapper: null });
  });

  it('finds Windows’ composer.phar beside the composer.bat that needs a shell', () => {
    const files = {
      'C:\\ProgramData\\ComposerSetup\\bin\\composer.bat': '@php "%~dp0composer.phar" %*\r\n',
      'C:\\ProgramData\\ComposerSetup\\bin\\composer.phar': PHAR,
    };
    const found = findComposer({
      pathEnv: 'C:\\ProgramData\\ComposerSetup\\bin',
      platform: 'win32',
      fs: fakeFs('win32', files),
    });
    expect(found).toEqual({ file: 'C:\\ProgramData\\ComposerSetup\\bin\\composer.phar' });
  });
});

describe('composerMissing', () => {
  it('says plainly that only a container tool’s shim was found, which doesn’t run with the site’s PHP', () => {
    expect(composerMissing('lerd')).toEqual({
      message: 'Composer wasn’t found: only Lerd’s container shim, which doesn’t run with this site’s PHP.',
      hint: 'Install Composer.',
    });
    expect(composerMissing('container').message).toContain('only a Docker or Podman shim');
    expect(composerMissing(null)).toEqual({ message: 'Composer wasn’t found', hint: 'Install Composer.' });
  });
});

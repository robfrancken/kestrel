import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { withCaptureHook } from '#core/applets/sites/detect';
import type { LaunchPlan } from '#core/applets/sites/supervisor';
import type { CaptureHook } from '#core/capture/php/hook';

// Capture and snapshot design §4.3 and Q2 (WP 13.20c): how a site's PHP starts with the capture hook. `artisan serve`
// drops PHP_INI_SCAN_DIR and SUITE_CAPTURE_DIR from its child where PHP fills $_ENV, and never passes `-d`, so the
// detected Laravel `web` process runs PHP's server with server.php directly, as artisan serve's child would, from the
// app's public folder (server.php reads it from the working folder). Its other PHP processes get the hook's ini
// folder after the default scan folder. Argv only, no shell.

const ROOT = path.join(path.sep, 'Users', 'dev', 'Code', 'shop');
const hook: CaptureHook = {
  prepend: path.join(path.sep, 'data', 'capture', 'php', 'prepend.php'),
  iniDir: path.join(path.sep, 'data', 'capture', 'php', 'ini'),
  spoolDir: path.join(path.sep, 'data', 'capture', 'sites', 'site-1', 'spool'),
};

const plan = (
  argv: string[],
  env: Record<string, string> = {},
  baseEnv: NodeJS.ProcessEnv = {},
): LaunchPlan => ({
  argv,
  baseEnv,
  env,
  cwd: ROOT,
  preferredPort: 8201,
  readiness: 'port',
  readyWithinMs: 30_000,
  runtime: 'PHP 8.4.3',
});

const web = {
  key: 'web',
  origin: 'detected' as const,
  argv: ['{php}', 'artisan', 'serve', '--host=127.0.0.1', '--port={port}', '--no-interaction'],
};
const laravel = { kind: 'laravel' as const, docroot: 'public' };
const none = () => false;

describe('withCaptureHook', () => {
  it('runs the detected web process as php -S with the prepend and server.php, from public/', () => {
    const started = plan(
      ['/opt/php/bin/php', 'artisan', 'serve', '--host=127.0.0.1', '--port={port}', '--no-interaction'],
      { PHP_CLI_SERVER_WORKERS: '4' },
    );
    const hooked = withCaptureHook(started, web, laravel, ROOT, hook, 'darwin', none);
    expect(hooked.argv).toEqual([
      '/opt/php/bin/php',
      '-d',
      // Quoted for PHP's ini reader: a Windows path with spaces, parentheses, `&` or `!` stays one value.
      `auto_prepend_file="${hook.prepend}"`,
      '-S',
      '127.0.0.1:{port}',
      path.join(
        ROOT,
        'vendor',
        'laravel',
        'framework',
        'src',
        'Illuminate',
        'Foundation',
        'resources',
        'server.php',
      ),
    ]);
    expect(hooked.cwd).toBe(path.join(ROOT, 'public'));
    expect(hooked.env).toEqual({ PHP_CLI_SERVER_WORKERS: '4', SUITE_CAPTURE_DIR: hook.spoolDir });
    expect(hooked).toMatchObject({ preferredPort: 8201, readiness: 'port', runtime: 'PHP 8.4.3' });
  });

  it('prefers the project’s own server.php, as artisan serve does', () => {
    const own = path.join(ROOT, 'server.php');
    const hooked = withCaptureHook(
      plan(['/opt/php/bin/php', 'artisan', 'serve']),
      web,
      laravel,
      ROOT,
      hook,
      'linux',
      (file) => file === own,
    );
    expect(hooked.argv.at(-1)).toBe(own);
  });

  it('gives another PHP process the hook’s ini folder after the default scan folder, or after the one it has', () => {
    const queue = {
      key: 'queue',
      origin: 'detected' as const,
      argv: ['{php}', 'artisan', 'queue:listen', '--tries=1'],
    };
    const started = plan(['/opt/php/bin/php', 'artisan', 'queue:listen', '--tries=1']);
    const hooked = withCaptureHook(started, queue, laravel, ROOT, hook, 'darwin', none);
    expect(hooked.argv).toEqual(started.argv);
    expect(hooked.cwd).toBe(ROOT);
    expect(hooked.env).toEqual({ PHP_INI_SCAN_DIR: `:${hook.iniDir}`, SUITE_CAPTURE_DIR: hook.spoolDir });

    const herd = withCaptureHook(
      plan(started.argv, {}, { PHP_INI_SCAN_DIR: 'C:\\Herd\\conf.d' }),
      queue,
      laravel,
      ROOT,
      hook,
      'win32',
      none,
    );
    expect(herd.env['PHP_INI_SCAN_DIR']).toBe(`C:\\Herd\\conf.d;${hook.iniDir}`);
  });

  it('hooks a recipe’s own PHP command through the ini folder, and leaves other programs alone', () => {
    const recipeWeb = {
      key: 'web',
      origin: 'project' as const,
      argv: ['{php}', 'artisan', 'serve', '--port={port}'],
    };
    const started = plan(['/opt/php/bin/php', 'artisan', 'serve', '--port={port}']);
    const hooked = withCaptureHook(started, recipeWeb, laravel, ROOT, hook, 'linux', none);
    expect(hooked.argv).toEqual(started.argv);
    expect(hooked.env['PHP_INI_SCAN_DIR']).toBe(`:${hook.iniDir}`);

    const vite = { key: 'vite', origin: 'detected' as const, argv: ['{pm}', 'run', 'dev'] };
    const node = plan(['/usr/bin/npm', 'run', 'dev']);
    expect(withCaptureHook(node, vite, laravel, ROOT, hook, 'linux', none)).toEqual(node);
  });

  it('leaves a site that isn’t Laravel as it is', () => {
    const phpWeb = {
      key: 'web',
      origin: 'detected' as const,
      argv: ['{php}', '-S', '127.0.0.1:{port}', '-t', 'public'],
    };
    const started = plan(['/opt/php/bin/php', '-S', '127.0.0.1:{port}', '-t', 'public']);
    expect(
      withCaptureHook(started, phpWeb, { kind: 'php', docroot: 'public' }, ROOT, hook, 'linux', none),
    ).toEqual(started);
  });
});

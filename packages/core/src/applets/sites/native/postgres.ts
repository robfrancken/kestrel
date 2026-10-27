import path from 'node:path';

import { brand } from '@suite/brand';

import { inside, sibling, type NativeContext, type NativeKind } from './config';

// A native Postgres (local sites Phase 3 plan §3.3): initdb with trust and no password (Q10), a pg_hba.conf that lets
// in this computer only (rewritten before every start), the server on 127.0.0.1 with its socket in the instance's own
// run folder (TCP only on Windows, or where that path would be too long), and pg_ctl's fast shutdown to stop it.

/** The longest Unix socket path Postgres takes: sun_path less its NUL, 104 bytes on macOS and 108 on Linux. */
const SOCKET_PATH_MAX: Partial<Record<NodeJS.Platform, number>> = { darwin: 103 };
const SOCKET_PATH_MAX_ELSEWHERE = 107;

/**
 * The socket folder: the run folder, or none (TCP only, which is what a site uses) on Windows, where
 * `<run>/.s.PGSQL.<port>` would be too long for this OS, or where a comma or a quote would change what the
 * comma-separated setting means.
 */
function socketDirectory(ctx: NativeContext): string {
  if (ctx.platform === 'win32' || /[,"]/.test(ctx.run)) return '';
  const socket = path.join(ctx.run, `.s.PGSQL.${ctx.port}`);
  const max = SOCKET_PATH_MAX[ctx.platform] ?? SOCKET_PATH_MAX_ELSEWHERE;
  return Buffer.byteLength(socket) > max ? '' : ctx.run;
}

function hba(ctx: NativeContext): string {
  return [
    `# Written by ${brand.name} before every start: connections from this computer only, and no passwords.`,
    // Windows has no Unix socket to allow.
    ...(ctx.platform === 'win32' ? [] : ['local all all trust']),
    'host all all 127.0.0.1/32 trust',
    'host all all ::1/128 trust',
    '',
  ].join('\n');
}

export const postgres: NativeKind = {
  kind: 'postgres',
  standard: { port: 5432, uiPort: null },
  init: (ctx) => [
    [
      sibling(ctx, 'initdb'),
      '-D',
      ctx.data,
      '-U',
      'postgres',
      '-A',
      'trust',
      '-E',
      'UTF8',
      '--no-locale',
      '--no-instructions',
    ],
  ],
  config: (ctx) => [{ file: inside(ctx, ctx.data, 'pg_hba.conf'), text: hba(ctx) }],
  run: (ctx) => [
    ctx.bin,
    '-D',
    ctx.data,
    '-c',
    'listen_addresses=127.0.0.1',
    '-c',
    `port=${ctx.port}`,
    '-c',
    `unix_socket_directories=${socketDirectory(ctx)}`,
  ],
  stop: (ctx) => [sibling(ctx, 'pg_ctl'), '-D', ctx.data, 'stop', '-m', 'fast', '-w', '-t', '10'],
};

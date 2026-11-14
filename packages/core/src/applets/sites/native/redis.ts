import { brand } from '@suite/brand';

import { configValue, inside, sibling, withoutEnv, type NativeContext, type NativeKind } from './config';

// Redis as Valkey (local sites Phase 3 plan §3.3, the #346 review's note for PR 11): from a valkey.conf {brand} writes
// before every start, bound to 127.0.0.1 (and ::1 where this computer has it) in protected mode, its snapshot in the
// data folder and no AOF, in the foreground so its log is the instance's, and CONFIG SET of protected configs, DEBUG and
// MODULE all refused, so a client can't move its files, load code or crash it on purpose. The default user may run
// every command but CONFIG SET and ACL (review of #355): any local process could otherwise `CONFIG SET bind 0.0.0.0`
// and put the instance on the LAN, or give itself CONFIG SET back. valkey-cli's shutdown stops it.

/** A string as Valkey's config reads one: double-quoted, a backslash and a quote escaped. */
const quoted = (ctx: NativeContext, value: string): string =>
  `"${configValue(ctx, value).replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;

const configFile = (ctx: NativeContext): string => inside(ctx, ctx.dir, 'valkey.conf');

export const redis: NativeKind = {
  kind: 'redis',
  standard: { port: 6379, uiPort: null },
  init: () => null,
  config: (ctx) => [
    {
      file: configFile(ctx),
      text: [
        `# Written by ${brand.name} before every start: connections from this computer only, and no passwords.`,
        'bind 127.0.0.1 -::1',
        `port ${ctx.port}`,
        'protected-mode yes',
        `dir ${quoted(ctx, ctx.data)}`,
        'save 3600 1',
        'appendonly no',
        'daemonize no',
        'enable-protected-configs no',
        'enable-debug-command no',
        'enable-module-command no',
        'user default on nopass ~* &* +@all -config|set -acl',
        '',
      ].join('\n'),
    },
  ],
  run: (ctx) => [ctx.bin, configFile(ctx)],
  stop: (ctx) => [sibling(ctx, 'valkey-cli'), '-h', '127.0.0.1', '-p', String(ctx.port), 'shutdown'],
  // The cli's password variables: there is no password to send.
  env: (base) => withoutEnv(base, ['REDISCLI_', 'VALKEYCLI_']),
};

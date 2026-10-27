import { describe, expect, it } from 'vitest';

import type { NativeContext } from '#core/applets/sites/native/config';
import { redis } from '#core/applets/sites/native/redis';

// WP 13.17b (local sites Phase 3 plan §3.3; SITES-17): Redis as Valkey, from a config {brand} writes: bound to
// 127.0.0.1 (and ::1 where there is one) in protected mode, its data in the instance's data folder, no AOF, in the
// foreground, and CONFIG SET of protected configs, DEBUG and MODULE all refused. Stop is valkey-cli's shutdown.

const ctx: NativeContext = {
  id: 'redis-9',
  kind: 'redis',
  line: '9',
  version: '9.0.6',
  bin: '/data/runtimes/redis/9.0.6/bin/valkey-server',
  dir: '/data/sites/services/redis-9',
  data: '/data/sites/services/redis-9/data',
  run: '/data/sites/services/redis-9/run',
  log: '/data/sites/services/redis-9/logs/redis-9.log',
  port: 6380,
  uiPort: null,
  platform: 'linux',
};

describe('redis', () => {
  it('writes a valkey.conf on loopback in protected mode, with protected configs, DEBUG and MODULE off', () => {
    const [conf, ...rest] = redis.config(ctx);
    expect(rest).toEqual([]);
    expect(conf?.file).toBe('/data/sites/services/redis-9/valkey.conf');
    expect((conf?.text ?? '').split('\n').filter((line) => line !== '' && !line.startsWith('#'))).toEqual([
      'bind 127.0.0.1 -::1',
      'port 6380',
      'protected-mode yes',
      'dir "/data/sites/services/redis-9/data"',
      'save 3600 1',
      'appendonly no',
      'daemonize no',
      'enable-protected-configs no',
      'enable-debug-command no',
      'enable-module-command no',
      // Review of #355: no client may CONFIG SET (bind, protected-mode, dir) or give itself that back through ACL.
      'user default on nopass ~* &* +@all -config|set -acl',
    ]);
    expect(redis.init(ctx)).toBeNull();
  });

  it('quotes the data folder as Valkey reads a quoted string, and refuses a line break', () => {
    const quoted = redis.config({ ...ctx, data: '/data/my "redis"\\x' })[0]?.text ?? '';
    expect(quoted).toContain('dir "/data/my \\"redis\\"\\\\x"\n');
    expect(() => redis.config({ ...ctx, data: '/data/a\nb' })).toThrow();
  });

  it('runs from that file, and stops with valkey-cli’s shutdown on loopback', () => {
    expect(redis.run(ctx)).toEqual([
      '/data/runtimes/redis/9.0.6/bin/valkey-server',
      '/data/sites/services/redis-9/valkey.conf',
    ]);
    expect(redis.stop(ctx)).toEqual([
      '/data/runtimes/redis/9.0.6/bin/valkey-cli',
      '-h',
      '127.0.0.1',
      '-p',
      '6380',
      'shutdown',
    ]);
  });

  it('drops the cli’s auth variables from its environment', () => {
    expect(redis.env?.({ PATH: '/usr/bin', REDISCLI_AUTH: 'x', VALKEYCLI_AUTH: 'y' })).toEqual({
      PATH: '/usr/bin',
    });
  });

  it('listens on 6379 when it is free', () => {
    expect(redis.standard).toEqual({ port: 6379, uiPort: null });
  });
});

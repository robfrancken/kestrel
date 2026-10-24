import { describe, expect, it } from 'vitest';
import type { z } from 'zod';

import { CORE_EVENTS, CORE_METHODS, parseSettingValue, SettingsSchema } from '#contracts/index';
import { ManagedRuntimeSchema } from '../managed';
import { SITES_METHODS } from '../methods';
import { NativeServiceSchema } from '../native';
import { SiteParitySchema } from '../parity';
import { SHARE_MINUTES, SiteShareSchema } from '../shares';
import { SITE_CHECK_ACTIONS, SITE_CHECK_IDS, SITE_PROBLEMS, SITES_REASONS, SiteSchema } from '../sites';
import { SystemPreviewSchema, SystemStepSchema } from '../system';

// Local sites Phase 3 (plan §5, 2.32.0): managed runtimes, system integration, native services, shares, parity and
// adopting worktrees. Several of these change the user's system or expose a site, so the bounds hold before the core
// acts on any of them, and nothing a renderer sends can name a URL to download, a file to write or a token to read.

const params = (method: keyof typeof SITES_METHODS) => SITES_METHODS[method].params;
const ok = (method: keyof typeof SITES_METHODS, value: unknown) => params(method).safeParse(value).success;

const NEW_METHODS = [
  'sites.managed.list',
  'sites.managed.install',
  'sites.managed.cancel',
  'sites.managed.remove',
  'sites.system.list',
  'sites.system.preview',
  'sites.system.apply',
  'sites.system.undo',
  'sites.system.check',
  'sites.native.list',
  'sites.native.start',
  'sites.native.stop',
  'sites.native.logs',
  'sites.native.remove',
  'sites.shares.tools',
  'sites.shares.start',
  'sites.shares.stop',
  'sites.shares.setToken',
  'sites.parity',
  'sites.branches.worktrees',
  'sites.branches.adopt',
] as const;

const hash = 'a'.repeat(64);

describe('the Phase 3 methods and events', () => {
  it('are in the catalogue, each on its work package', () => {
    for (const method of NEW_METHODS) expect(Object.hasOwn(CORE_METHODS, method), method).toBe(true);
    expect(SITES_METHODS['sites.managed.install'].impl).toBe('13.15');
    expect(SITES_METHODS['sites.system.apply'].impl).toBe('13.16');
    expect(SITES_METHODS['sites.native.start'].impl).toBe('13.17');
    expect(SITES_METHODS['sites.shares.start'].impl).toBe('13.18');
    expect(SITES_METHODS['sites.parity'].impl).toBe('13.21');
    expect(SITES_METHODS['sites.branches.adopt'].impl).toBe('13.22');
    expect(CORE_EVENTS['sites.managed.progress'].routing).toBe('broadcast');
    expect(CORE_EVENTS['sites.system.changed'].routing).toBe('broadcast');
    expect(CORE_EVENTS['sites.native.changed'].routing).toBe('broadcast');
  });

  it('install by kind and version only: never a URL, a host or a checksum from the renderer', () => {
    expect(ok('sites.managed.install', { kind: 'php', version: '8.4.23' })).toBe(true);
    expect(ok('sites.managed.install', { kind: 'caddy', version: '2.11.7' })).toBe(false);
    expect(ok('sites.managed.install', { kind: 'php', version: '8.4; rm -rf ~' })).toBe(false);
    expect(
      params('sites.managed.install').parse({ kind: 'node', version: '24.1.0', url: 'https://x' }),
    ).toEqual({
      kind: 'node',
      version: '24.1.0',
    });
  });

  it('bind a system change to the preview the user saw', () => {
    expect(ok('sites.system.apply', { kind: 'testNames', previewHash: hash })).toBe(true);
    expect(ok('sites.system.apply', { kind: 'testNames', previewHash: hash.slice(1) })).toBe(false);
    expect(ok('sites.system.apply', { kind: 'firewall', previewHash: hash })).toBe(false);
    expect(ok('sites.system.undo', { kind: 'caTrust' })).toBe(false);
    expect(ok('sites.system.preview', { kind: 'lowPorts', undo: true })).toBe(true);
    expect(ok('sites.system.preview', { kind: 'lowPorts', undo: false })).toBe(false);
  });

  it('show a system step’s file as bounded text, and its commands as argv', () => {
    const write = {
      action: 'writeFile',
      path: '/etc/resolver/test',
      content: 'nameserver 127.0.0.1\n',
      admin: true,
    };
    expect(SystemStepSchema.safeParse(write).success).toBe(true);
    expect(SystemStepSchema.safeParse({ ...write, content: 'x'.repeat(64 * 1024 + 1) }).success).toBe(false);
    expect(SystemStepSchema.safeParse({ ...write, path: 'etc/resolver/test' }).success).toBe(false);
    expect(
      SystemStepSchema.safeParse({
        action: 'removeFile',
        path: '/etc/hosts',
        expectSha256: 'nope',
        admin: true,
      }).success,
    ).toBe(false);
    expect(
      SystemStepSchema.safeParse({ action: 'run', argv: ['sysctl', '-w', 'a=1'], admin: true }).success,
    ).toBe(true);
    expect(SystemStepSchema.safeParse({ action: 'run', argv: 'sysctl -w a=1', admin: true }).success).toBe(
      false,
    );
    const preview = { previewHash: hash, kind: 'lowPorts', undo: false, mechanism: 'sysctl', steps: [write] };
    expect(SystemPreviewSchema.safeParse({ ...preview, manual: true, script: '#!/bin/sh\n' }).success).toBe(
      true,
    );
    expect(SystemPreviewSchema.safeParse({ ...preview, manual: false, script: null }).success).toBe(true);
  });

  it('name native services by kind and line only', () => {
    expect(ok('sites.native.start', { id: 'postgres-18' })).toBe(true);
    expect(ok('sites.native.start', { id: 'mysql-8.4' })).toBe(true);
    for (const id of ['mysql-8.4;rm', 'oracle-23', 'mysql', '../mysql-8.4', 'redis-1.2.3'])
      expect(ok('sites.native.start', { id }), id).toBe(false);
    expect(ok('sites.native.remove', { id: 'mysql-8.4', data: true, typed: 'mysql-8.4' })).toBe(true);
    expect(ok('sites.native.logs', { id: 'mysql-8.4', tail: 2001 })).toBe(false);
  });

  it('share with an expiry from the fixed list, on a private address only', () => {
    const start = { siteId: 'site-1', kind: 'lan', minutes: 60, requireKey: true, address: '192.168.1.20' };
    expect(ok('sites.shares.start', start)).toBe(true);
    expect([...SHARE_MINUTES]).toEqual([15, 60, 240, 480]);
    expect(ok('sites.shares.start', { ...start, minutes: 30 })).toBe(false);
    expect(ok('sites.shares.start', { ...start, minutes: undefined })).toBe(false);
    expect(ok('sites.shares.start', { ...start, kind: 'tailscale' })).toBe(false);
    expect(ok('sites.shares.start', { ...start, address: 'example.com' })).toBe(false);
    expect(ok('sites.shares.start', { ...start, siteId: 'x'.repeat(65) })).toBe(false);
  });

  it('take a tunnel token write-only, as printable ASCII of at most 512 characters', () => {
    expect(ok('sites.shares.setToken', { kind: 'ngrok', token: '2abcDEF_ghi' })).toBe(true);
    expect(ok('sites.shares.setToken', { kind: 'ngrok', token: null })).toBe(true);
    for (const token of ['', 'has space', 'x'.repeat(513), 'tab\there', 'é'])
      expect(ok('sites.shares.setToken', { kind: 'ngrok', token }), JSON.stringify(token)).toBe(false);
    expect(ok('sites.shares.setToken', { kind: 'cloudflare', token: 'abc' })).toBe(false);
  });

  it('never carry a token in any Phase 3 result', () => {
    const keys = (schema: z.ZodType, seen = new Set<z.ZodType>()): string[] => {
      if (seen.has(schema)) return [];
      seen.add(schema);
      const def = (schema as { def?: Record<string, unknown> }).def ?? {};
      const children: z.ZodType[] = [];
      const shape = (def['shape'] ?? {}) as Record<string, z.ZodType>;
      const own = Object.keys(shape);
      children.push(...Object.values(shape));
      for (const key of ['element', 'innerType', 'in', 'out', 'valueType', 'left', 'right', 'schema'])
        if (def[key]) children.push(def[key] as z.ZodType);
      for (const option of (def['options'] ?? []) as z.ZodType[]) children.push(option);
      return [...own, ...children.flatMap((child) => keys(child, seen))];
    };
    for (const method of NEW_METHODS)
      expect(keys(SITES_METHODS[method].result), method).not.toContain('token');
  });

  it('adopt a worktree by a path without NUL, and parity by environment', () => {
    expect(ok('sites.branches.adopt', { projectId: 'p1', path: '/Users/dev/Code/shop-hotfix' })).toBe(true);
    expect(ok('sites.branches.adopt', { projectId: 'p1', path: '/x\0y' })).toBe(false);
    expect(ok('sites.parity', { projectId: 'p1', environmentKey: 'production' })).toBe(true);
    expect(ok('sites.parity', { projectId: 'p1', environmentKey: 'Prod Uction' })).toBe(false);
  });

  it('starts an install from a rung, with fixCheck answering its id', () => {
    const result = SITES_METHODS['sites.fixCheck'].result;
    expect(result.safeParse({ process: null, installId: 'install-1' }).success).toBe(true);
    expect(result.safeParse({ process: 'task-vendor' }).success).toBe(true);
  });
});

describe('the Phase 3 types', () => {
  it('keep the health ladder’s order, with trustProxies after appUrl', () => {
    expect(SITE_CHECK_IDS.indexOf('trustProxies')).toBe(SITE_CHECK_IDS.indexOf('appUrl') + 1);
    expect(SITE_CHECK_ACTIONS).toEqual([
      'composerInstall',
      'packagesInstall',
      'copyEnvExample',
      'installPhp',
      'installNode',
      'prepareEnv',
    ]);
    for (const problem of ['proxiesNotTrusted', 'serviceNotInstalled'])
      expect(SITE_PROBLEMS, problem).toContain(problem);
    for (const reason of [
      'notAvailableHere',
      'runtimeInUse',
      'notSharable',
      'notCreatedHere',
      'serviceNotInstalled',
    ])
      expect(SITES_REASONS, reason).toContain(reason);
  });

  it('give a site its share, and parity names only', () => {
    const share = {
      kind: 'cloudflare',
      state: 'on',
      url: 'https://quiet-river.trycloudflare.com',
      address: null,
      startedAt: '2026-10-24T10:00:00.000Z',
      expiresAt: '2026-10-24T11:00:00.000Z',
      requireKey: true,
      problem: null,
    };
    expect(SiteShareSchema.safeParse(share).success).toBe(true);
    expect(SiteSchema.shape.share.safeParse(null).success).toBe(true);
    const parity = {
      site: { id: 's1', name: 'shop' },
      server: null,
      env: [{ key: 'STRIPE_SECRET', local: 'set', server: 'unknown' }],
      localEnv: 'present',
      serverEnv: 'unknown',
      truncated: false,
      php: { local: '8.4.3', server: null, match: 'unknown' },
      extensions: [],
      problems: ['noServer'],
    };
    expect(SiteParitySchema.safeParse(parity).success).toBe(true);
    // A value never fits where a key goes.
    expect(
      SiteParitySchema.safeParse({ ...parity, env: [{ key: 'A=sk_live_1', local: 'set', server: 'set' }] })
        .success,
    ).toBe(false);
    expect(
      SiteParitySchema.safeParse({ ...parity, env: [{ key: 'A', local: 'sk_live_1', server: 'set' }] })
        .success,
    ).toBe(false);
  });

  it('bound managed runtimes and native services', () => {
    const runtime = {
      kind: 'php',
      version: '8.4.23',
      line: '8.4',
      size: 21_000_000,
      diskBytes: null,
      state: 'available',
      update: null,
      inUse: false,
      host: 'dl.static-php.dev',
      licence: 'PHP-3.01',
    };
    expect(ManagedRuntimeSchema.safeParse(runtime).success).toBe(true);
    expect(ManagedRuntimeSchema.safeParse({ ...runtime, size: -1 }).success).toBe(false);
    const service = {
      id: 'mysql-8.4',
      kind: 'mysql',
      line: '8.4',
      version: null,
      available: true,
      state: 'notInstalled',
      port: null,
      uiPort: null,
      dataBytes: null,
      problem: null,
      usedBy: [],
      env: [{ key: 'DB_PASSWORD', value: '' }],
      unread: null,
    };
    expect(NativeServiceSchema.safeParse(service).success).toBe(true);
    // The env lines never carry a secret value.
    expect(
      NativeServiceSchema.safeParse({ ...service, env: [{ key: 'DB_PASSWORD', value: 'x' }] }).success,
    ).toBe(false);
  });
});

describe('the Phase 3 settings', () => {
  it('have their defaults and bounds', () => {
    expect(SettingsSchema.parse({})).toMatchObject({
      'sites.dnsPort': 15353,
      'sites.httpsPort': 8443,
      'sites.simpleMode': false,
      'sites.idleMinutes': 0,
    });
    expect(parseSettingValue('sites.httpsPort', 443)).toBe(443);
    expect(() => parseSettingValue('sites.dnsPort', 53)).toThrow();
    expect(() => parseSettingValue('sites.idleMinutes', 1441)).toThrow();
  });
});

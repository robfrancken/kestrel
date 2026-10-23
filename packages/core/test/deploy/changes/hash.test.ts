import type { ServerOperation } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { canonicalJson, changeSetHash } from '#core/applets/deploy/changes/hash';

// Deploy Phase 2 plan §3.1 step 6: a change set's hash is SHA-256 of canonical JSON over the applet, the Server, the
// request, every field of every operation, the risk class and createdAt.

const file: ServerOperation = {
  kind: 'file',
  path: '/etc/cron.d/app-var-www-shop',
  owner: 'root',
  group: 'root',
  mode: '0644',
  before: 'old\n',
  beforeHash: 'a'.repeat(64),
  after: 'new\n',
  diff: '-old\n+new',
  drift: 'outOfDate',
};
const command: ServerOperation = {
  kind: 'command',
  argv: ['systemctl', 'reload', 'nginx'],
  sudo: true,
  why: 'reload',
};
const packages: ServerOperation = { kind: 'packages', install: ['php8.3-fpm'], remove: [], sources: [] };

const facts = {
  serverId: 's1',
  request: { area: 'cron', projectId: 'p1', environmentKey: 'staging', action: 'apply' } as const,
  operations: [file, command, packages],
  riskClass: 'write' as const,
  createdAt: '2026-10-24T09:00:00.000Z',
};

/** The same facts with one operation field replaced. */
function changed(index: number, key: string, value: unknown) {
  const operations = facts.operations.map((op, i) => (i === index ? { ...op, [key]: value } : op));
  return { ...facts, operations: operations as ServerOperation[] };
}

/** Each change set's own random salt (review of #293); these tests fix one. */
const SALT = '5a'.repeat(32);
const hashOf = (input: Parameters<typeof changeSetHash>[0]): string => changeSetHash(input, SALT);

describe('changeSetHash', () => {
  it('writes JSON with sorted keys at every depth', () => {
    expect(canonicalJson({ b: [{ d: 1, c: null }], a: 'x' })).toBe('{"a":"x","b":[{"c":null,"d":1}]}');
    expect(canonicalJson({ a: undefined, b: 1 })).toBe('{"b":1}');
  });

  it('mixes in the change set’s own salt, so a stored hash confirms no guess of what it covers (review of #293)', () => {
    expect(changeSetHash(facts, SALT)).toBe(hashOf(facts));
    expect(changeSetHash(facts, '6b'.repeat(32))).not.toBe(hashOf(facts));
  });

  it('is the same for the same facts in any key order', () => {
    const reordered = {
      createdAt: facts.createdAt,
      riskClass: facts.riskClass,
      operations: facts.operations.map((op) => Object.fromEntries(Object.entries(op).reverse())),
      request: { action: 'apply', environmentKey: 'staging', projectId: 'p1', area: 'cron' } as const,
      serverId: 's1',
    };
    expect(hashOf(reordered as typeof facts)).toBe(hashOf(facts));
    expect(hashOf(facts)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('covers every field of every operation', () => {
    const base = hashOf(facts);
    const variants: Array<[number, string, unknown]> = [
      [0, 'path', '/etc/cron.d/app-other'],
      [0, 'owner', 'deploy'],
      [0, 'group', 'deploy'],
      [0, 'mode', '0600'],
      [0, 'before', 'older\n'],
      [0, 'beforeHash', 'b'.repeat(64)],
      [0, 'after', 'newer\n'],
      [0, 'diff', '-old\n+newer'],
      [0, 'drift', 'handEdited'],
      [1, 'argv', ['systemctl', 'restart', 'nginx']],
      [1, 'sudo', false],
      [1, 'why', 'restart'],
      [2, 'install', ['php8.3-cli']],
      [2, 'remove', ['php8.2-fpm']],
      [2, 'sources', ['ppa:ondrej/php']],
    ];
    for (const [index, key, value] of variants)
      expect(hashOf(changed(index, key, value)), `${index}.${key}`).not.toBe(base);
    expect(hashOf({ ...facts, operations: [command, file, packages] })).not.toBe(base);
  });

  it('covers the Server, the request, the class and the time', () => {
    const base = hashOf(facts);
    expect(hashOf({ ...facts, serverId: 's2' })).not.toBe(base);
    expect(hashOf({ ...facts, request: { ...facts.request, environmentKey: 'production' } })).not.toBe(base);
    expect(hashOf({ ...facts, riskClass: 'destructive' })).not.toBe(base);
    expect(hashOf({ ...facts, createdAt: '2026-10-24T09:00:00.001Z' })).not.toBe(base);
  });
});

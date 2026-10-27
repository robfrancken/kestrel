import { createHash } from 'node:crypto';

import { brand } from '@suite/brand';
import { describe, expect, it } from 'vitest';

import { provision, PROVISION_MODULE_CHECKS } from '#core/applets/deploy/changes/areas/provision';
import type { ModuleInput } from '#core/applets/deploy/changes/areas/provision/module';
import { NODESOURCE_KEY, NODESOURCE_SOURCES } from '#core/applets/deploy/changes/areas/provision/node';
import { asOperations, described, facts, probe, profile, server } from './fixtures';
import { checkOperations } from '#core/applets/deploy/changes/script';

// Node (deploy Phase 3 plan §3.4, Q5): NodeSource's repository for the profile's LTS major, with its signing key
// bundled and pinned (no key is fetched), then `nodejs`; or Ubuntu's own `nodejs`. Done when /usr/bin/node, not a
// user's own, has the profile's major (review of #330).

const exe = brand.executableName;
/** NodeSource's repository key (`NSolid <nsolid-gpg@nodesource.com>`), as deb.nodesource.com serves it. */
const NODESOURCE_FINGERPRINT = '6F71F525282841EEDAF851B42F59B5F99B1BE0B4';

/** An OpenPGP v4 key's fingerprint: SHA-1 over 0x99, the key packet's length and its body (RFC 4880 §12.2). */
function fingerprintOf(armored: string): string {
  const lines = armored.split('\n');
  const start = lines.findIndex((line) => line === '') + 1;
  const end = lines.findIndex((line) => line.startsWith('=') || line.startsWith('-----END'));
  const data = Buffer.from(lines.slice(start, end).join(''), 'base64');
  const tag = data[0]!;
  let length: number;
  let offset: number;
  if ((tag & 0x40) !== 0) {
    length = data[1]! < 192 ? data[1]! : ((data[1]! - 192) << 8) + data[2]! + 192;
    offset = data[1]! < 192 ? 2 : 3;
  } else {
    const size = [1, 2, 4][tag & 3]!;
    length = data.readUIntBE(1, size);
    offset = 1 + size;
  }
  const header = Buffer.from([0x99, length >> 8, length & 0xff]);
  return createHash('sha1')
    .update(Buffer.concat([header, data.subarray(offset, offset + length)]))
    .digest('hex')
    .toUpperCase();
}

const check = (input: Partial<ModuleInput> = {}) =>
  PROVISION_MODULE_CHECKS.node!.check({ server, probe, profile, facts: facts(), live: new Map(), ...input });

const plan = (request: Parameters<typeof provision.plan>[0]['request']) =>
  provision.plan({
    request,
    server,
    probe,
    privilege: 'root',
    environment: null,
    appUser: null,
    live: new Map(),
  });

describe('the node module', () => {
  it('adds NodeSource’s repository, then installs nodejs from it', () => {
    expect(check()).toMatchObject({
      done: false,
      found: 'No Node',
      requests: [
        { area: 'provision', step: 'nodeSource', major: 24 },
        { area: 'provision', step: 'node', source: 'nodesource', major: 24 },
      ],
    });
    expect(check({ facts: facts({ nodeMajor: 24 }) })).toMatchObject({ done: true, found: 'Node 24' });
    expect(check({ facts: facts({ nodeMajor: 22 }) })?.done).toBe(false);
  });

  it('installs Ubuntu’s own nodejs from the archive, any major, or nothing for no Node', () => {
    const archive = { ...profile, node: { source: 'archive' } as const };
    expect(check({ profile: archive })?.requests).toEqual([
      { area: 'provision', step: 'node', source: 'archive', major: null },
    ]);
    expect(check({ profile: archive, facts: facts({ nodeMajor: 18 }) })?.done).toBe(true);
    expect(check({ profile: { ...profile, node: null } })).toBeNull();
  });
});

describe('the nodeSource and node steps', () => {
  it('pins NodeSource’s signing key, and writes it inline in its apt source', async () => {
    expect(fingerprintOf(NODESOURCE_KEY)).toBe(NODESOURCE_FINGERPRINT);
    const planned = plan({ area: 'provision', step: 'nodeSource', major: 24 });
    expect(described(planned.operations)).toEqual([`file ${NODESOURCE_SOURCES}`]);
    expect(NODESOURCE_SOURCES).toBe(`/etc/apt/sources.list.d/${exe}-nodesource.sources`);
    const body = planned.operations[0]?.kind === 'file' ? (planned.operations[0].body ?? '') : '';
    const [head = '', key = ''] = body.split('Signed-By:\n');
    await expect(head).toMatchFileSnapshot('golden/nodesource.sources.golden');
    // deb822 folds the key: each line indented, an empty one as ` .`.
    expect(
      key
        .split('\n')
        .filter(Boolean)
        .map((line) => (line === ' .' ? '' : line.slice(1)))
        .join('\n'),
    ).toBe(NODESOURCE_KEY.trimEnd());
    expect(planned.serverReaches).toEqual(['deb.nodesource.com']);
    expect(() => checkOperations(asOperations(planned.operations))).not.toThrow();
    expect(() => plan({ area: 'provision', step: 'nodeSource', major: 23 })).toThrow('major');
  });

  it('installs nodejs from NodeSource or the archive', () => {
    const nodesource = plan({ area: 'provision', step: 'node', source: 'nodesource', major: 24 });
    expect(described(nodesource.operations)).toEqual(['packages']);
    expect(nodesource.operations[0]).toMatchObject({ install: ['nodejs'], sources: [] });
    expect(nodesource.serverReaches).toEqual(['deb.nodesource.com']);
    const archive = plan({ area: 'provision', step: 'node', source: 'archive', major: null });
    expect(archive.serverReaches).toEqual(['archive.ubuntu.com', 'security.ubuntu.com']);
  });
});

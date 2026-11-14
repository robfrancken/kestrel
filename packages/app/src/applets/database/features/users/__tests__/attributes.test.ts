import type { DbPrincipal, SecurityCapabilities } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { attributePatch, attributeSpecs } from '../composables/attributes';

// The attribute form (WP 5.11 plan §2.9): its fields from the driver's descriptor (K3), never from the engine, and a
// patch with only what changed.

const security: SecurityCapabilities = {
  hosts: false,
  attributes: [
    { key: 'superuser', label: 'Superuser', kind: 'boolean', principals: ['role', 'user'] },
    {
      key: 'connectionLimit',
      label: 'Connection limit',
      kind: 'integer',
      principals: ['user'],
      min: -1,
      unlimited: -1,
    },
  ],
  membership: { admin: true, inherit: true, set: true },
  config: true,
  dropOwned: true,
  privileges: [],
  templates: [],
};
const principal: DbPrincipal = {
  name: 'app',
  host: null,
  kind: 'user',
  canLogin: true,
  attributes: { superuser: false, connectionLimit: 20, builtIn: false },
  memberOf: [],
  passwordExpiresAt: null,
  locked: null,
};

describe('attributeSpecs', () => {
  it('lists the descriptor’s attributes for the kind of account', () => {
    expect(attributeSpecs(security, 'user').map((spec) => spec.key)).toEqual([
      'superuser',
      'connectionLimit',
    ]);
    expect(attributeSpecs(security, 'role').map((spec) => spec.key)).toEqual(['superuser']);
    expect(attributeSpecs(undefined, 'user')).toEqual([]);
  });
});

describe('attributePatch', () => {
  it('holds only what changed, and nothing when nothing did', () => {
    expect(
      attributePatch(principal, { canLogin: true, attributes: { superuser: false, connectionLimit: 20 } }),
    ).toBeNull();
    expect(
      attributePatch(principal, { canLogin: false, attributes: { superuser: false, connectionLimit: 5 } }),
    ).toEqual({
      canLogin: false,
      attributes: { connectionLimit: 5 },
    });
  });

  it('treats a missing value and null alike', () => {
    expect(
      attributePatch({ ...principal, attributes: {} }, { canLogin: true, attributes: { validUntil: null } }),
    ).toBeNull();
  });
});

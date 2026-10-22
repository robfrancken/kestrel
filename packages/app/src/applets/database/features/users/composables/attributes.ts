import type {
  DbPrincipal,
  PrincipalAttributeSpec,
  PrincipalDraft,
  SecurityCapabilities,
} from '@suite/contracts';

// The attribute form (WP 5.11 plan §2.9): its fields come from the driver's descriptor (K3), so the UI never knows
// the engine, and an edit stages a patch with only the fields that differ from the account as listed.

export type AttributeValues = Record<string, string | number | boolean | null>;

export function attributeSpecs(
  security: SecurityCapabilities | undefined,
  kind: DbPrincipal['kind'],
): PrincipalAttributeSpec[] {
  return (security?.attributes ?? []).filter((spec) => spec.principals.includes(kind));
}

const same = (a: unknown, b: unknown): boolean => (a ?? null) === (b ?? null);

/** The fields of `edited` that differ from `principal`, or null when none does. */
export function attributePatch(
  principal: DbPrincipal,
  edited: { canLogin: boolean; attributes: AttributeValues },
): Partial<Omit<PrincipalDraft, 'password'>> | null {
  const patch: Partial<Omit<PrincipalDraft, 'password'>> = {};
  if (edited.canLogin !== principal.canLogin) patch.canLogin = edited.canLogin;
  const changed = Object.entries(edited.attributes).filter(
    ([key, value]) => !same(value, principal.attributes[key]),
  );
  if (changed.length > 0) patch.attributes = Object.fromEntries(changed);
  return Object.keys(patch).length === 0 ? null : patch;
}

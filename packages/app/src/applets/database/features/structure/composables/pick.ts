import type { ObjectRef } from '@suite/contracts';

// Which object a typed name means (review of #571). schema.search covers the whole connection and ignores case, so
// one name can match objects in several schemas, or names that differ only in case. Each step keeps its matches
// when it has any: first the exact-case names, then those in the current database and schema. One left is the pick;
// more than one is never decided by search order.

const narrow = (refs: ObjectRef[], keep: (ref: ObjectRef) => boolean): ObjectRef[] => {
  const kept = refs.filter(keep);
  return kept.length > 0 ? kept : refs;
};

export function pickExact(
  refs: readonly ObjectRef[],
  name: string,
  here: { database: string | null; schema: string | null },
): { ref: ObjectRef } | { ambiguous: ObjectRef[] } {
  const matches = refs.filter((ref) => ref.name.toLowerCase() === name.toLowerCase());
  const left = narrow(
    narrow(matches, (ref) => ref.name === name),
    (ref) =>
      (here.database === null || ref.database === here.database) &&
      (here.schema === null || ref.schema === here.schema),
  );
  return left.length === 1 && left[0] ? { ref: left[0] } : { ambiguous: left };
}

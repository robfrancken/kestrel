import type { EnvironmentTag, ObjectRef } from '@suite/contracts';

import type { Translate } from './context';

// Names for the object dialogs' titles: "Drop table orders on prod-eu (production)?" (spec 03 §8).

export interface ConnectionLabel {
  connection: string;
  environment: string;
}

export function connectionLabel(t: Translate, name: string, environment: EnvironmentTag): ConnectionLabel {
  return { connection: name, environment: t(`structure.environment.${environment}`) };
}

export function objectTitle(t: Translate, ref: ObjectRef): { kind: string; name: string } {
  return { kind: t(`structure.kind.${ref.kind}`), name: ref.name };
}

/** The name behind its schema, else its database ("archive.orders"): two same-named objects never read alike. */
export function qualifiedName(ref: ObjectRef): string {
  const owner = ref.schema ?? ref.database;
  return owner ? `${owner}.${ref.name}` : ref.name;
}
